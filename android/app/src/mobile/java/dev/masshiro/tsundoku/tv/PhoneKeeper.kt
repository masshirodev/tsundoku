package dev.masshiro.tsundoku.tv

import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network as AndroidNetwork
import android.net.NetworkCapabilities
import android.os.StatFs
import android.system.Os
import android.system.OsConstants
import android.util.Log
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

/** The phone and tablet app's keeper: one per process, shared by the activity and the service. */
fun keeperOf(context: Context): Keeper? = PhoneKeeper.of(context)

/**
 * KEEP ON PHONE on the phone (doc/OFFLINE.md, "Kept on the phone"): the
 * queue's rules are [KeepQueue]'s; this is where they meet the device. It
 * keeps the queue in `files/kept/keep.json`, the items' files under
 * `files/kept/<computer>/<series>/<item>/`, and those of THIS PHONE's own
 * chapters under a folder of LOCAL's beside them ([LocalFiles]); copies one item
 * at a time on a thread of its own, and holds [KeepService] in the foreground while it
 * does, so the copy goes on with the app closed.
 *
 * Android's own buttons: "Clear cache" leaves these files (they are not in
 * the cache folder); "Clear storage" and uninstalling remove them.
 */
class PhoneKeeper private constructor(private val context: Context) : Keeper {
	private val root = File(context.filesDir, "kept")
	private val saved = File(root, "keep.json")
	private val copier = KeepCopier()

	/** THIS PHONE's own chapters: LOCAL's library's, on this device alone. */
	private val mine = LocalFiles(File(root, LOCAL_FOLDER))
	private val fetcher =
		LocalCopier(
			engine = { head, body -> LocalEngine.handle(context as Application, head, body) },
			site = NativeFetch::answer
		)
	private val lock = Any()
	private val q: KeepQueue

	/** Plans and sweeps: each waits on a computer, and a sweep asks several. */
	private val io = Executors.newFixedThreadPool(3)

	/** The one copying thread. */
	private val loop = Executors.newSingleThreadExecutor()

	@Volatile private var running = false

	/** Whether the copy loop is running: the service stays up only while it is. */
	val isRunning get() = running

	/**
	 * Android's daily limit on background copying was reached (Android 15's
	 * six hours of `dataSync` in 24): the loop stays stopped until the app is
	 * in front again, which also gives the limit back.
	 */
	@Volatile private var timedOut = false

	/** A change worth looking again for: a network, a removal, a setting. */
	private val nudge = Semaphore(0)

	/** The item copying now, and how much of it is in. */
	@Volatile private var current: KeepQueue.Queued? = null

	@Volatile private var share = 0.0

	/** Items that must stop copying (removed, paused), by key. */
	private val stopped = java.util.Collections.synchronizedSet(mutableSetOf<String>())

	/** The service while it is up, told of every change it draws. */
	@Volatile var service: KeepService? = null

	init {
		root.mkdirs()
		q = KeepQueue.fromJson(runCatching { saved.readText() }.getOrNull())
		synchronized(lock) {
			for (gone in q.reconcile { itemDir(it.origin, it.series, it.id).resolve(KeepQueue.ITEM_RECORD).isFile })
				Log.i(LOG, "kept ${gone.origin} ${gone.series}/${gone.id} is no longer on disk")
			tidyDisk()
			mine.tidy()
			q.localBytes = mine.bytes()
			save()
		}
		watchNetwork()
	}

	// ---- the bridge's calls -------------------------------------------------------------------------

	override fun keep(origin: String, server: String, series: Long, which: Set<Long>?, done: (String) -> Unit) {
		io.execute {
			when (val a = copier.plan(origin, series)) {
				is KeepCopier.PlanAnswer.Got -> {
					synchronized(lock) {
						q.answered(origin)
						q.pick(origin, server, a.plan, which, System.currentTimeMillis())
						save()
					}
					done("1")
					kick()
				}
				else -> done("")
			}
		}
	}

	override fun unkeep(origin: String, series: Long?, which: Any) {
		val removed = synchronized(lock) { q.remove(origin, series, which).also { save() } }
		drop(removed)
		// REMOVE ALL takes what was kept from computers; LOCAL's own chapters are its library's.
		if (origin.isEmpty() && series == null) computers().forEach { it.deleteRecursively() }
		changed()
	}

	override fun state(origin: String): String =
		synchronized(lock) { q.stateJson(origin, free(), network(), progress()) }

	override fun list(): String = synchronized(lock) { q.listJson(free(), network()) }

	override fun control(action: String, origin: String, series: Long?) {
		var removed: KeepQueue.Removed? = null
		synchronized(lock) {
			when (action) {
				"pause" -> q.pause(origin, series)
				"resume" -> q.resume(origin, series)
				"retry" -> q.retry(origin, series)
				"data" -> q.dataOnce = true
				"stop" -> if (series != null) removed = q.stop(origin, series)
			}
			save()
		}
		removed?.let(::drop)
		if (action == "pause") {
			val c = current
			val held = c != null && (series == null || (c.origin == origin && c.series == series))
			if (held && c != null) stopped += KeepQueue.keyOf(c.origin, c.series, c.id)
		}
		changed()
	}

	override fun settings(): String = synchronized(lock) { q.settingsJson() }

	override fun set(name: String, value: String) {
		val did = synchronized(lock) { q.set(name, value).also { if (it) save() } }
		if (did) changed()
	}

	override fun sweep(origins: List<String>, deep: Boolean, done: (String) -> Unit) {
		io.execute {
			var went = 0
			for (origin in origins) {
				val ids = synchronized(lock) { q.series.filter { it.origin == origin }.map { it.id } }
				if (ids.isEmpty()) continue
				val hidden = copier.hidden(origin, ids) ?: continue
				val removed =
					synchronized(lock) {
						q.answered(origin)
						q.hidden(origin, hidden).also { save() }
					}
				drop(removed)
				for (id in hidden) seriesDir(origin, id).deleteRecursively()
				went += hidden.size
				if (!deep) continue
				// The rest: a series kept whole takes what is new, and a newer copy is copied again.
				for (id in ids - hidden) {
					val a = copier.plan(origin, id, sweep = true)
					if (a is KeepCopier.PlanAnswer.Got) synchronized(lock) { q.refresh(origin, a.plan).also { save() } }
				}
			}
			done(went.toString())
			kick(fromUser = false)
		}
	}

	/** The app is in front: what waited for somebody to pass a site's check asks again. */
	override fun wake() {
		synchronized(lock) { if (q.checksReady()) save() }
		kick()
	}

	override fun localBytes(): Long = synchronized(lock) { q.localBytes }

	// ---- LOCAL's calls (LocalHost) -------------------------------------------------------------------

	/**
	 * LOCAL's queue, said whole ([KeepQueue.local]); answers it back as it
	 * stands, with the chapters it was not told how to fetch. [said] is
	 * `{order: [ids], add: [{id, path, head, body, info, bytes}]}`.
	 */
	fun localQueue(said: String): String {
		val o = JSONObject(said)
		val ids = o.optJSONArray("order") ?: JSONArray()
		val order = (0 until ids.length()).map { ids.getLong(it) }
		val add = o.optJSONArray("add") ?: JSONArray()
		val plans = (0 until add.length()).mapNotNull { KeepQueue.localPlan(add.getJSONObject(it)) }
		val (heard, unknown) =
			synchronized(lock) {
				val heard = q.local(order, plans)
				for (gone in heard.left) stopped += keyOf(gone)
				save()
				heard to q.unknown(order)
			}
		if (heard.changed) changed() else service?.refresh()
		return localState().put("unknown", JSONArray(unknown)).toString()
	}

	private fun localState(): JSONObject = synchronized(lock) { q.localJson(network(), current, free()) }

	/** PAUSE and RESUME, RETRY of [ids], or the engine having been sent what it lacked. */
	fun localControl(action: String, ids: List<Long>): String {
		when (action) {
			"pause" -> control(action, "", null)
			"resume" -> {
				// A press, so somebody is there.
				synchronized(lock) { q.checksReady() }
				control(action, "", null)
			}
			"retry" -> {
				synchronized(lock) {
					q.retryLocal(ids)
					save()
				}
				changed()
			}
			"ready" -> {
				synchronized(lock) {
					q.localReady()
					save()
				}
				changed()
			}
		}
		return localState().toString()
	}

	/** Every chapter LOCAL has on the phone: `[{path, size, at}]`. */
	fun localList(): String =
		JSONArray(mine.list().map { JSONObject().put("path", it.path).put("size", it.bytes).put("at", it.at) }).toString()

	fun localRead(path: String, start: Long, end: Long): ByteArray? = mine.read(path, start, end)

	/** REMOVE FILE and DELETE: the file goes, and the space with it. Answers whether there is no such file now. */
	fun localRemove(path: String): Boolean {
		val bytes = mine.remove(path)
		if (bytes > 0) {
			synchronized(lock) { q.localBytes = (q.localBytes - bytes).coerceAtLeast(0) }
			changed()
		}
		return mine.at(path)?.isFile != true
	}

	// ---- the queue ------------------------------------------------------------------------------------

	/** Something changed that the queue may go on for: wake a waiting loop, or start one. */
	private fun changed() {
		nudge.release()
		service?.refresh()
		kick()
	}

	/**
	 * Start the loop and the service when there is work and they are not
	 * running. Every call but the loop's own comes from a page or the app in
	 * front ([fromUser]), which ends a [timedOut] wait.
	 */
	private fun kick(fromUser: Boolean = true) {
		if (fromUser) timedOut = false else if (timedOut) return
		val work = synchronized(lock) { q.hasWork() }
		if (!work) return
		synchronized(this) {
			if (running) {
				nudge.release()
				return
			}
			running = true
		}
		startService()
		loop.execute(::run)
	}

	private fun startService() {
		if (service != null) return
		try {
			ContextCompat.startForegroundService(context, Intent(context, KeepService::class.java))
		} catch (e: Exception) {
			// Not from the background (Android 12 on): the queue still runs while the process lives.
			Log.w(LOG, "the copying service could not start: ${e.javaClass.simpleName}")
		}
	}

	private fun run() {
		try {
			while (!timedOut) {
				val now = System.currentTimeMillis()
				val d = synchronized(lock) { q.next(network(), free(), now) }
				service?.refresh()
				when (d) {
					is KeepQueue.Decision.Copy -> copy(d.item)
					is KeepQueue.Decision.Wait ->
						when (d.reason) {
							// Waits a change will end: a retry's time, Wi-Fi, a network.
							KeepQueue.WAIT_RETRY -> nudge.tryAcquire((d.at ?: now) - now + 50, TimeUnit.MILLISECONDS)
							KeepQueue.WAIT_WIFI, KeepQueue.WAIT_OFFLINE -> nudge.tryAcquire(LOOK_AGAIN_MS, TimeUnit.MILLISECONDS)
							// Paused, the limit, the phone full: only a press ends those.
							else -> return
						}
					KeepQueue.Decision.Idle -> return
				}
				nudge.drainPermits()
			}
		} catch (e: Exception) {
			Log.w(LOG, "the copy loop stopped: $e")
		} finally {
			synchronized(this) { running = false }
			service?.finish()
			// A press that came in as the loop ended starts it again.
			if (synchronized(lock) { q.next(network(), free(), System.currentTimeMillis()) is KeepQueue.Decision.Copy }) kick(fromUser = false)
		}
	}

	private fun keyOf(item: KeepQueue.Queued) = KeepQueue.keyOf(item.origin, item.series, item.id)

	private fun copy(item: KeepQueue.Queued) {
		val fetch = item.plan.fetch
		if (fetch != null) return fetchLocal(item, fetch)
		val key = keyOf(item)
		stopped -= key
		current = item
		share = 0.0
		val part = File(seriesDir(item.origin, item.series), "${item.id}$PART")
		val weight = item.plan.bytes
		var lastTold = 0L
		val result =
			copier.copy(
				item.origin,
				item.plan,
				part,
				progress = { bytes ->
					share = if (weight > 0) (bytes.toDouble() / weight).coerceIn(0.0, 0.99) else 0.0
					val t = System.currentTimeMillis()
					if (t - lastTold > 1000) {
						lastTold = t
						service?.refresh()
					}
				},
				cancelled = { key in stopped || synchronized(lock) { item !in q.queue } }
			)
		current = null
		val now = System.currentTimeMillis()
		when (result) {
			is KeepCopier.Copy.Done -> {
				val final = itemDir(item.origin, item.series, item.id)
				// The old copy stays readable until the new one is whole, then the two swap.
				val old = File(final.parentFile, "${item.id}$OLD")
				old.deleteRecursively()
				if (final.exists()) final.renameTo(old)
				// Its files' names are entries of its own folder: on the disk before it is named kept.
				syncFolder(part)
				val moved = part.renameTo(final)
				if (moved) syncFolder(final.parentFile)
				old.deleteRecursively()
				synchronized(lock) {
					if (moved && item in q.queue) {
						q.answered(item.origin)
						q.copied(item, result.bytes, now)
					} else if (!moved) q.failed(item, KeepQueue.REASON_ERROR, now)
					else final.deleteRecursively()
					save()
				}
			}
			KeepCopier.Copy.Changed -> {
				part.deleteRecursively()
				val a = copier.plan(item.origin, item.series)
				synchronized(lock) {
					val fresh = (a as? KeepCopier.PlanAnswer.Got)?.plan?.items?.firstOrNull { it.id == item.id }
					when {
						fresh != null -> q.changed(item, fresh)
						a is KeepCopier.PlanAnswer.Missing || a is KeepCopier.PlanAnswer.Got -> q.failed(item, KeepQueue.REASON_GONE, now)
						else -> q.failed(item, KeepQueue.REASON_OFFLINE, now)
					}
					save()
				}
			}
			is KeepCopier.Copy.Failed -> {
				part.deleteRecursively()
				synchronized(lock) {
					q.failed(item, result.reason, now)
					save()
				}
			}
			KeepCopier.Copy.Cancelled -> part.deleteRecursively()
		}
		stopped -= key
		service?.refresh()
	}

	/** A chapter of LOCAL's, from its source: LocalCopier's, then renamed into place and out of the queue. */
	private fun fetchLocal(item: KeepQueue.Queued, fetch: KeepQueue.Fetch) {
		val key = keyOf(item)
		stopped -= key
		val file = mine.at(fetch.path)
		val part = mine.part(fetch.path)
		if (file == null || part == null) {
			synchronized(lock) {
				q.failed(item, KeepQueue.REASON_ERROR, System.currentTimeMillis())
				save()
			}
			return
		}
		current = item
		share = 0.0
		val began = CheckDesk.now()
		val had = if (file.isFile) file.length() else 0
		val result =
			runCatching {
				fetcher.copy(
					fetch,
					part,
					progress = { done, pages ->
						item.pagesDone = done
						item.pages = pages
						share = (done.toDouble() / pages).coerceIn(0.0, 0.99)
						service?.refresh()
					},
					cancelled = { key in stopped || synchronized(lock) { item !in q.queue } }
				)
			}.getOrElse {
				// The call's own words may name the source's settings: only its kind is said.
				Log.w(LOG, "a chapter of this phone's could not be fetched: ${it.javaClass.simpleName}")
				LocalCopier.Result.Failed(KeepQueue.REASON_ERROR)
			}
		current = null
		val moved = result is LocalCopier.Result.Done && part.renameTo(file)
		if (moved) syncFolder(file.parentFile) else part.delete()
		synchronized(lock) {
			when (result) {
				is LocalCopier.Result.Done ->
					if (!moved) q.failed(item, KeepQueue.REASON_ERROR, System.currentTimeMillis())
					else if (item in q.queue) {
						q.answered(KeepQueue.LOCAL)
						q.localBytes -= had
						q.fetched(item, result.bytes)
					} else {
						// Cancelled as its last page landed.
						file.delete()
						q.localBytes -= had
					}
				is LocalCopier.Result.Failed -> {
					// The site wants a person: nobody to ask with the app put away, or one who said no.
					val missed = CheckDesk.missedSince(began)
					if (missed == null) q.failed(item, result.reason, System.currentTimeMillis()) else q.needsCheck(item)
					// Brought to the front while the page was still trying by itself.
					if (missed == Checks.Outcome.NOBODY && CheckDesk.someoneThere()) q.checksReady()
				}
				LocalCopier.Result.NeedsApk -> q.needsApk(item)
				LocalCopier.Result.Cancelled -> Unit
			}
			save()
		}
		stopped -= key
		service?.refresh()
	}

	// ---- what the service draws ------------------------------------------------------------------------

	/** The notification's facts, read at once. */
	data class Summary(
		val items: Int,
		val done: Int,
		val bytes: Long,
		val doneBytes: Long,
		val series: Int,
		val waiting: String?,
		val failed: Int,
		val network: String,
		val left: Int
	)

	fun summary(): Summary =
		synchronized(lock) {
			val open = q.queue.filter { !it.failed }
			Summary(
				q.batch.items,
				q.batch.done,
				q.batch.bytes,
				q.batch.doneBytes + ((current?.plan?.bytes ?: 0).coerceAtLeast(0) * share).toLong(),
				open.map { it.origin to it.series }.toSet().size,
				q.waiting,
				q.queue.count { it.failed },
				network(),
				open.size
			)
		}

	/** Android's time limit on copying in the background was reached: stop, and go on when the app is opened. */
	fun timedOut() {
		timedOut = true
		current?.let { stopped += KeepQueue.keyOf(it.origin, it.series, it.id) }
		synchronized(lock) { save() }
		Log.i(LOG, "the daily limit on background copying was reached: the queue waits for the app")
	}

	// ---- the device ---------------------------------------------------------------------------------------

	/** wifi (an unmetered network, Tailscale over Wi-Fi included), data, or none. */
	private fun network(): String {
		val cm = context.getSystemService(ConnectivityManager::class.java) ?: return KeepQueue.NET_NONE
		val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return KeepQueue.NET_NONE
		if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return KeepQueue.NET_NONE
		return if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)) KeepQueue.NET_WIFI else KeepQueue.NET_DATA
	}

	private fun free(): Long = runCatching { StatFs(context.filesDir.path).availableBytes }.getOrDefault(-1)

	private fun progress(): KeepQueue.Progress? =
		current?.let { KeepQueue.Progress(KeepQueue.keyOf(it.origin, it.series, it.id), share) }

	/** A network that comes or changes wakes a loop waiting for one. */
	private fun watchNetwork() {
		val cm = context.getSystemService(ConnectivityManager::class.java) ?: return
		runCatching {
			cm.registerDefaultNetworkCallback(
				object : ConnectivityManager.NetworkCallback() {
					override fun onAvailable(network: AndroidNetwork) = nudge.release()

					override fun onCapabilitiesChanged(network: AndroidNetwork, caps: NetworkCapabilities) = nudge.release()
				}
			)
		}
	}

	// ---- files ---------------------------------------------------------------------------------------------

	private fun originDir(origin: String) = File(root, folderOf(origin))

	private fun seriesDir(origin: String, series: Long) = File(originDir(origin), series.toString())

	private fun itemDir(origin: String, series: Long, id: Long) = File(seriesDir(origin, series), id.toString())

	private fun drop(removed: KeepQueue.Removed) {
		for (k in removed.kept) itemDir(k.origin, k.series, k.id).deleteRecursively()
		for (r in removed.queued) {
			stopped += KeepQueue.keyOf(r.origin, r.series, r.id)
			File(seriesDir(r.origin, r.series), "${r.id}$PART").deleteRecursively()
		}
	}

	/** The folders of the computers' files: every one here but LOCAL's, whose chapters this queue doesn't name. */
	private fun computers(): List<File> =
		root.listFiles().orEmpty().filter { it.isDirectory && it.name != LOCAL_FOLDER }

	/** At start: half-copied folders go (their items stay queued), and so does any folder nothing keeps. */
	private fun tidyDisk() {
		val keep = q.kept.map { itemDir(it.origin, it.series, it.id).path }.toSet()
		for (o in computers())
			for (s in o.listFiles().orEmpty().filter { it.isDirectory }) {
				for (i in s.listFiles().orEmpty()) if (i.path !in keep) i.deleteRecursively()
				if (s.listFiles().isNullOrEmpty()) s.delete()
			}
	}

	/**
	 * The queue, written whole and synced before it takes the old one's name: an
	 * empty `keep.json` reads as an empty queue, and the next start's [tidyDisk]
	 * would then delete every computer's kept folder. A write that fails leaves the
	 * old one as it was. Under [lock] after every item, so the sync costs a few ms
	 * each time.
	 */
	private fun save() {
		val tmp = File(root, "keep.json.tmp")
		val written =
			try {
				FileOutputStream(tmp).use { out ->
					out.write(q.toJson().toByteArray())
					out.fd.sync()
				}
				true
			} catch (_: IOException) {
				false
			}
		if (written && tmp.renameTo(saved)) syncFolder(root) else Log.w(LOG, "could not save the queue")
	}

	/**
	 * A rename is on the disk once the folder holding it is: its entry is synced
	 * too. Quietly: the file in it is whole either way, and a folder that can't
	 * be synced must not fail a chapter that is.
	 */
	private fun syncFolder(dir: File?) {
		if (dir == null) return
		runCatching {
			val fd = Os.open(dir.path, OsConstants.O_RDONLY, 0)
			try {
				Os.fsync(fd)
			} finally {
				Os.close(fd)
			}
		}
	}

	companion object {
		const val LOG = "TsundokuKeep"
		private const val PART = ".part"
		private const val OLD = ".old"

		/** LOCAL's folder beside the computers': no computer's is called this ([folderOf] of an origin has its scheme). */
		const val LOCAL_FOLDER = "local"

		/** How often a queue waiting for Wi-Fi or a network looks again, beside the network's own news. */
		private const val LOOK_AGAIN_MS = 60_000L

		@Volatile private var one: PhoneKeeper? = null

		fun of(context: Context): PhoneKeeper =
			one ?: synchronized(this) { one ?: PhoneKeeper(context.applicationContext).also { one = it } }

		/** A filesystem name for a computer: its origin with anything but letters, digits, dots and dashes as `_`. */
		fun folderOf(origin: String): String = origin.replace(Regex("[^A-Za-z0-9.-]"), "_")
	}
}
