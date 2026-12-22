package dev.masshiro.tsundoku.tv

import org.json.JSONArray
import org.json.JSONObject

/**
 * What the phone keeps, and the one queue that copies it (doc/OFFLINE.md,
 * "Kept on the phone"): KEEP ON PHONE in a computer's library copies
 * chapters, books and episodes into the app's own storage as real files,
 * which stay until they are removed.
 *
 * This is the model and its rules, pure but for org.json, so KeepQueueTest
 * holds them without a device: which item copies next and when the queue
 * waits instead, what a failure does, what removing and hiding take, and the
 * two answers the pages draw from (`keepState`, `keepList`). The copying, the
 * files and the foreground service are the phone app's (src/mobile,
 * PhoneKeeper.kt); this class never touches a file.
 *
 * The rules, as the owner accepted them:
 *
 * - **One queue, in the order things were picked.** An item counts as kept
 *   only once it is whole ([copied]).
 * - **Out of room is not a failure.** The queue stops before the first item
 *   that does not fit, under the LIMIT or above the 2 GB the app always
 *   leaves free, and waits; nothing kept is ever removed to make room, and
 *   removing anything lets it go on ([next]).
 * - **A failed item is tried again by itself**, three tries in all as the
 *   computer's queue counts them (`MAX_TRIES`), waiting longer each time, and again whenever its computer answers after being away
 *   ([answered]); the queue moves on meanwhile. Gone from the computer (a
 *   404) is not tried again.
 * - **THE FILE CHANGED is a routine re-copy**, never a failure ([changed]):
 *   a kept item with a newer version is queued again, and the old copy is
 *   kept, and counted, until the new one is whole.
 * - **PAUSE holds through a restart**: it is part of what is saved.
 * - **MOBILE DATA**: NO waits for Wi-Fi, CHAPTERS lets pages and books go and
 *   holds episodes, ALL lets everything go; COPY NOW ON DATA lets this queue
 *   run once, until it empties or Wi-Fi returns.
 *
 * THIS PHONE's own downloads stand in the same queue, under the same rules
 * (doc/OFFLINE.md, "Downloaded on this phone"): a chapter of LOCAL's, fetched
 * from its source by the app's engine ([Fetch]) where a computer's is copied
 * from its computer. What is different is what is kept of it. LOCAL's library
 * says which chapters those are, and what each is called, so here one is only
 * in line; once it is whole its file is LOCAL's, counted ([localBytes]) and
 * never listed: the app cannot know which of LOCAL's series are hidden.
 */
class KeepQueue {
	/** One file of an item: fetched from [url] on its computer, kept under [name] in the item's folder. */
	data class FileRef(val url: String, val name: String)

	/**
	 * How a chapter of LOCAL's is fetched: the engine's own `getPageList` call,
	 * as the frame it takes ([head], [body] in base64), since a page's address
	 * dies with the engine's process and a plan of addresses would be stale by
	 * its turn. [path] is where its CBZ goes under LOCAL's folder
	 * ([LocalFiles]), [info] the ComicInfo.xml inside it. [stamp] says which
	 * extension and settings the call was made for: LOCAL reads it back, and says
	 * the chapter again when an update or a setting has made it old.
	 *
	 * [body] carries the source's preferences, which can hold a password: kept
	 * in the app's private storage only, never logged, and gone with the item.
	 */
	data class Fetch(val path: String, val head: String, val body: String, val info: String, val stamp: String = "")

	/** One item of a series' plan (`GET /api/keep/series/<id>`): a chapter, a book or an episode. */
	data class Plan(
		val id: Long,
		val entries: List<Long>,
		val label: String,
		val version: String,
		/** What the computer says it weighs; -1 when it cannot say. */
		val bytes: Long,
		val read: Boolean,
		val files: List<FileRef>,
		/** A chapter of LOCAL's, which has no [files]. */
		val fetch: Fetch? = null
	)

	/** A series' plan: what it is, and every item it can keep, in reading order. */
	data class SeriesPlan(val id: Long, val title: String, val kind: String, val unit: String, val items: List<Plan>)

	/** A batch's counts: "Keeping 14 of 40 · 612 MB of 1.7 GB". Reset when a pick lands in an empty queue. */
	data class Batch(var items: Int = 0, var done: Int = 0, var bytes: Long = 0, var doneBytes: Long = 0) {
		fun reset() {
			items = 0
			done = 0
			bytes = 0
			doneBytes = 0
		}
	}

	/** A series the phone keeps something of, or follows ([whole]). */
	class Series(
		val origin: String,
		val id: Long,
		var title: String,
		var kind: String,
		var unit: String,
		/** The computer's name as SERVERS showed it at the pick. */
		var server: String,
		/** ALL: items the computer adds later are copied as they arrive. */
		var whole: Boolean = false,
		var paused: Boolean = false,
		/** When it was last picked: STOP AND REMOVE takes what was kept since. */
		var pickedAt: Long = 0,
		val batch: Batch = Batch()
	)

	/** An item on the phone, whole. */
	data class Kept(
		val origin: String,
		val series: Long,
		val id: Long,
		val version: String,
		val bytes: Long,
		val label: String,
		val read: Boolean,
		val keptAt: Long,
		val entries: List<Long>
	)

	/** An item waiting to be copied, or re-copied ([recopy]: a kept one with a newer version). */
	class Queued(
		val origin: String,
		val series: Long,
		val unit: String,
		var plan: Plan,
		var recopy: Boolean = false,
		var tries: Int = 0,
		var nextAt: Long = 0,
		/** The last failure's reason: offline, gone, error. */
		var reason: String? = null,
		var failed: Boolean = false
	) {
		val id get() = plan.id

		/** Pages in, and pages in all, while LOCAL's is being fetched. */
		var pagesDone = 0
		var pages = 0

		/** Back in line as if never tried. */
		fun afresh() {
			failed = false
			tries = 0
			nextAt = 0
			reason = null
		}

		/** The engine has no copy of its extension: LOCAL has to send it ([localReady]). */
		val needsApk get() = reason == REASON_APK

		/** Its site wants a person to pass its browser check, and none has ([checksReady]). */
		val needsCheck get() = reason == REASON_CHECK
	}

	/** What LOCAL's word did: the items that [left], for the caller to stop, and whether anything [changed]. */
	class Heard(val left: List<Queued>, val changed: Boolean)

	/** What the queue does next. */
	sealed class Decision {
		data class Copy(val item: Queued) : Decision()

		/** It waits: [reason] is what the band says (wifi, limit, full, offline, paused); [at] when to look again, if a time will do it. */
		data class Wait(val reason: String, val at: Long? = null) : Decision()

		/** Nothing to copy. */
		data object Idle : Decision()
	}

	var limit: Long = DEFAULT_LIMIT
	var data: String = DATA_NO
	var paused = false

	/** COPY NOW ON DATA, until the queue empties or Wi-Fi returns. */
	var dataOnce = false
	val batch = Batch()

	/** What LOCAL's downloaded chapters weigh, read from the disk ([LocalFiles.bytes]), never saved. */
	var localBytes: Long = 0

	/** What the queue last decided, for the band; null while it copies or has nothing. */
	var waiting: String? = null

	val series = mutableListOf<Series>()
	val kept = mutableListOf<Kept>()
	val queue = mutableListOf<Queued>()

	// ---- reading --------------------------------------------------------------------------

	fun seriesOf(origin: String, id: Long): Series? = series.firstOrNull { it.origin == origin && it.id == id }

	fun keptOf(origin: String, series: Long, id: Long): Kept? =
		kept.firstOrNull { it.origin == origin && it.series == series && it.id == id }

	fun queuedOf(origin: String, series: Long, id: Long): Queued? =
		queue.firstOrNull { it.origin == origin && it.series == series && it.id == id }

	/** Every byte kept, all computers and LOCAL's own: what the LIMIT is weighed against. */
	fun keptBytes(): Long = kept.sumOf { it.bytes } + localBytes

	/** Whether there is anything the queue would copy, paused or not: the boot notice asks. */
	fun hasWork(): Boolean = queue.any { !it.failed }

	/** Work that is not held by a PAUSE: what a restart leaves waiting. */
	fun unpausedWork(): Int =
		if (paused) 0 else queue.count { !it.failed && seriesOf(it.origin, it.series)?.paused != true }

	// ---- picking ----------------------------------------------------------------------------

	/**
	 * KEEP ON PHONE: [which] is the item ids picked, or null for ALL (the series
	 * kept whole). Items already kept at this version, or already queued, are
	 * skipped; a kept item at another version is queued again. Answers how many
	 * joined the queue.
	 */
	fun pick(origin: String, server: String, plan: SeriesPlan, which: Set<Long>?, now: Long): Int {
		val s = upsert(origin, server, plan)
		s.pickedAt = now
		if (which == null) s.whole = true
		return enqueue(s, plan.items.filter { which == null || it.id in which })
	}

	/**
	 * A plan read again (at a sweep, or a pick): titles and read flags follow
	 * it; a series kept whole takes the items it has not got; a kept item
	 * whose version moved is queued again (THE FILE CHANGED, routinely).
	 */
	fun refresh(origin: String, plan: SeriesPlan): Int {
		val s = seriesOf(origin, plan.id) ?: return 0
		upsert(origin, s.server, plan)
		val wanted =
			plan.items.filter { p ->
				val k = keptOf(origin, plan.id, p.id)
				if (k != null) k.version != p.version else s.whole
			}
		return enqueue(s, wanted)
	}

	private fun upsert(origin: String, server: String, plan: SeriesPlan): Series {
		val s =
			seriesOf(origin, plan.id)
				?: Series(origin, plan.id, plan.title, plan.kind, plan.unit, server).also { series += it }
		s.title = plan.title
		s.kind = plan.kind
		s.unit = plan.unit
		if (server.isNotEmpty()) s.server = server
		// Read flags follow the computer, for REMOVE READ.
		for (p in plan.items) {
			val i = kept.indexOfFirst { it.origin == origin && it.series == plan.id && it.id == p.id }
			if (i >= 0 && kept[i].read != p.read) kept[i] = kept[i].copy(read = p.read)
		}
		return s
	}

	private fun enqueue(s: Series, items: List<Plan>): Int {
		if (queue.none { !it.failed }) {
			batch.reset()
			dataOnce = false
		}
		if (queue.none { it.origin == s.origin && it.series == s.id && !it.failed }) s.batch.reset()
		var added = 0
		for (p in items) {
			val k = keptOf(s.origin, s.id, p.id)
			if (k != null && k.version == p.version) continue
			val q = queuedOf(s.origin, s.id, p.id)
			if (q != null) {
				// Already waiting: it copies what the computer says now.
				q.plan = p
				continue
			}
			queue += Queued(s.origin, s.id, s.unit, p, recopy = k != null)
			val weight = p.bytes.coerceAtLeast(0)
			batch.items++
			batch.bytes += weight
			s.batch.items++
			s.batch.bytes += weight
			added++
		}
		return added
	}

	// ---- this phone's own ----------------------------------------------------------------------

	/**
	 * LOCAL's queue as LOCAL has it: [order] is every chapter it waits for, first
	 * to last, and [added] the ones it says how to fetch. What it no longer
	 * lists leaves; what is already here stays as it is, its tries and its
	 * progress with it, so the same word said twice changes nothing. LOCAL's
	 * items change places among themselves only: a computer's keep theirs.
	 * Answers what it did: a queue that stopped for want of room looks again
	 * after a change, since the chapter that didn't fit may be gone or no longer
	 * first, and not after the same word, which comes every few seconds.
	 */
	fun local(order: List<Long>, added: List<Plan>): Heard {
		val before = queue.filter { it.origin == LOCAL }.map { it.id to it.plan }
		val mine = queue.filter { it.origin == LOCAL }.associateBy { it.id }.toMutableMap()
		if (queue.none { !it.failed }) {
			batch.reset()
			dataOnce = false
		}
		for (p in added) {
			if (p.id !in order) continue
			val had = mine[p.id]
			if (had != null) {
				// Another extension or other settings: what failed with the old ones
				// says nothing of these, so its tries start again.
				if (had.plan.fetch?.stamp != p.fetch?.stamp) had.afresh()
				had.plan = p
				continue
			}
			mine[p.id] = Queued(LOCAL, 0, UNIT_CHAPTER, p)
			batch.items++
			batch.bytes += p.bytes.coerceAtLeast(0)
		}
		val wanted = order.distinct().mapNotNull { mine[it] }
		val gone = queue.filter { q -> q.origin == LOCAL && wanted.none { it === q } }
		val next = ArrayDeque(wanted)
		val out = queue.filter { it !in gone }.map { if (it.origin == LOCAL) next.removeFirst() else it }
		queue.clear()
		queue += out
		queue += next
		return Heard(gone, queue.filter { it.origin == LOCAL }.map { it.id to it.plan } != before)
	}

	/** The chapters of [order] this queue was never told how to fetch. */
	fun unknown(order: List<Long>): List<Long> =
		order.filter { id -> queue.none { it.origin == LOCAL && it.id == id } }

	/** [item] of LOCAL's is whole on the phone: it leaves the queue, its file LOCAL's to attach. */
	fun fetched(item: Queued, bytes: Long) {
		if (!queue.remove(item)) return
		localBytes += bytes
		batch.done++
		batch.doneBytes += bytes
		if (queue.none { !it.failed }) dataOnce = false
	}

	/**
	 * The engine has lost the extension of [item]: only LOCAL has the APK, so it
	 * waits for LOCAL, with no try spent, and the ones after it go on.
	 */
	fun needsApk(item: Queued) {
		if (item !in queue) return
		item.reason = REASON_APK
		item.nextAt = Long.MAX_VALUE
	}

	/**
	 * The site of [item] has a browser check only a person can pass, and nobody
	 * did: it waits for the app to be in front, with no try spent. So does every
	 * other chapter of its source, or each would ask in turn.
	 */
	fun needsCheck(item: Queued) {
		if (item !in queue) return
		val source = item.plan.fetch?.stamp.orEmpty()
		for (q in queue)
			if (q === item || (q.origin == LOCAL && !q.failed && source.isNotEmpty() && q.plan.fetch?.stamp == source)) {
				q.reason = REASON_CHECK
				q.nextAt = Long.MAX_VALUE
			}
	}

	/** Somebody is there to be asked: what waited for that goes on. Answers whether anything did. */
	fun checksReady(): Boolean {
		val waited = queue.filter { it.needsCheck }
		for (q in waited) {
			q.reason = null
			q.nextAt = 0
		}
		return waited.isNotEmpty()
	}

	/** RETRY in LOCAL: these of its chapters go back in line, their tries fresh. */
	fun retryLocal(ids: Collection<Long>) {
		for (q in queue)
			if (q.origin == LOCAL && q.failed && q.id in ids) q.afresh()
	}

	/** LOCAL sent the engine what it lacked: what waited for that goes on. */
	fun localReady() {
		for (q in queue)
			if (q.needsApk) {
				q.reason = null
				q.nextAt = 0
			}
	}

	/** LOCAL's queue as LOCAL draws it, and why the whole queue waits, if it does. */
	fun localJson(network: String, current: Queued?, free: Long = -1): JSONObject {
		val items = JSONArray()
		for (q in queue.filter { it.origin == LOCAL })
			items.put(
				JSONObject()
					.put("id", q.id)
					.put("s", if (q.failed) "failed" else if (q === current) "copying" else "waiting")
					.put("tries", q.tries)
					.put("nextAt", if (q.needsApk || q.needsCheck) 0 else q.nextAt)
					.put("reason", q.reason ?: JSONObject.NULL)
					.put("done", if (q === current) q.pagesDone else 0)
					.put("pages", if (q === current) q.pages else 0)
					.put("stamp", q.plan.fetch?.stamp.orEmpty())
			)
		return JSONObject()
			.put("items", items)
			.put("paused", paused)
			.put("waiting", waiting ?: JSONObject.NULL)
			.put("limit", limit)
			.put("reserve", RESERVE)
			.put("free", free)
			.put("kept", keptBytes())
			.put("network", network)
	}

	// ---- the queue ---------------------------------------------------------------------------

	/**
	 * What to copy next. [network] is wifi, data or none; [free] the device's
	 * free bytes (-1: it cannot say, and only the LIMIT is asked).
	 */
	fun next(network: String, free: Long, now: Long): Decision {
		if (network == NET_WIFI) dataOnce = false
		val open = queue.filter { !it.failed }
		if (open.isEmpty()) return Decision.Idle.also { waiting = null }
		if (paused) return Decision.Wait(WAIT_PAUSED).also { waiting = it.reason }
		if (network == NET_NONE) return Decision.Wait(WAIT_OFFLINE).also { waiting = it.reason }
		val running = open.filter { seriesOf(it.origin, it.series)?.paused != true }
		if (running.isEmpty()) return Decision.Wait(WAIT_PAUSED).also { waiting = it.reason }
		val onData = network == NET_DATA && !dataOnce
		val allowed =
			running.filter {
				!onData || data == DATA_ALL || (data == DATA_CHAPTERS && it.unit != UNIT_EPISODE)
			}
		if (allowed.isEmpty()) return Decision.Wait(WAIT_WIFI).also { waiting = it.reason }
		val due = allowed.filter { it.nextAt <= now }
		if (due.isEmpty()) {
			val at = allowed.minOf { it.nextAt }
			waiting = null
			// Nothing left but what only LOCAL's page or a person can help: no clock ends that.
			return if (at == Long.MAX_VALUE) Decision.Wait(WAIT_LOCAL) else Decision.Wait(WAIT_RETRY, at)
		}
		val first = due.first()
		val need = first.plan.bytes.coerceAtLeast(0)
		// A re-copy replaces what is already counted, so only the phone's own
		// room is asked of it, never the LIMIT.
		if (!first.recopy && limit > 0 && keptBytes() + need > limit)
			return Decision.Wait(WAIT_LIMIT).also { waiting = it.reason }
		if (free >= 0 && free - need < RESERVE) return Decision.Wait(WAIT_FULL).also { waiting = it.reason }
		waiting = null
		return Decision.Copy(first)
	}

	/** [item] is whole on the phone, [bytes] of it: kept from now on, the old copy's place taken. */
	fun copied(item: Queued, bytes: Long, now: Long) {
		if (!queue.remove(item)) return
		kept.removeAll { it.origin == item.origin && it.series == item.series && it.id == item.id }
		val p = item.plan
		kept += Kept(item.origin, item.series, p.id, p.version, bytes, p.label, p.read, now, p.entries)
		batch.done++
		batch.doneBytes += bytes
		seriesOf(item.origin, item.series)?.batch?.let {
			it.done++
			it.doneBytes += bytes
		}
		if (queue.none { !it.failed }) dataOnce = false
	}

	/**
	 * [item] did not copy. Gone (a 404) is final at once; anything else is
	 * tried again after each of [BACKOFF_MS], then marked failed with its
	 * reason: three tries in all, as the computer's queue (`MAX_TRIES`).
	 */
	fun failed(item: Queued, reason: String, now: Long) {
		if (item !in queue) return
		item.reason = reason
		if (reason == REASON_GONE) {
			item.failed = true
			return
		}
		item.tries++
		if (item.tries > BACKOFF_MS.size) item.failed = true
		else item.nextAt = now + BACKOFF_MS[item.tries - 1]
	}

	/** THE FILE CHANGED: the computer has a newer copy. It copies that, as routine, with its tries left as they were. */
	fun changed(item: Queued, plan: Plan) {
		if (item !in queue) return
		item.plan = plan
		item.nextAt = 0
	}

	/** [origin] answered after being away: what failed for want of it is tried again at once. */
	fun answered(origin: String) {
		for (q in queue)
			if (q.origin == origin && q.reason == REASON_OFFLINE) {
				q.failed = false
				q.tries = 0
				q.nextAt = 0
			}
	}

	// ---- removing ----------------------------------------------------------------------------

	/** What a removal took: the kept items whose files go, for the caller to delete. */
	data class Removed(val kept: List<Kept>, val queued: List<Queued>)

	/**
	 * REMOVE FROM PHONE. [which]: item ids, [ALL] (the series, and it stops
	 * following new items), or [READ] (what its last plan said was read).
	 * [origin] and [seriesId] both empty with [ALL]: everything kept from a
	 * computer. LOCAL's own chapters are no part of it: they are in LOCAL's
	 * library, which is where they are removed.
	 */
	fun remove(origin: String, seriesId: Long?, which: Any): Removed {
		if (origin.isEmpty() && seriesId == null && which == ALL) {
			val out = Removed(kept.toList(), queue.filter { it.origin != LOCAL })
			kept.clear()
			queue.removeAll { it.origin != LOCAL }
			series.clear()
			if (queue.isEmpty()) batch.reset()
			return out
		}
		val sid = seriesId ?: return Removed(emptyList(), emptyList())
		val inSeries = { o: String, s: Long -> o == origin && s == sid }
		val k: List<Kept>
		val q: List<Queued>
		when (which) {
			ALL -> {
				k = kept.filter { inSeries(it.origin, it.series) }
				q = queue.filter { inSeries(it.origin, it.series) }
				seriesOf(origin, sid)?.whole = false
			}
			READ -> {
				k = kept.filter { inSeries(it.origin, it.series) && it.read }
				q = emptyList()
			}
			is Set<*> -> {
				k = kept.filter { inSeries(it.origin, it.series) && it.id in which }
				q = queue.filter { inSeries(it.origin, it.series) && it.id in which }
			}
			else -> return Removed(emptyList(), emptyList())
		}
		kept.removeAll(k.toSet())
		queue.removeAll(q.toSet())
		tidy()
		return Removed(k, q)
	}

	/** A series hidden on its computer: everything of it goes, with no trace. */
	fun hidden(origin: String, ids: Set<Long>): Removed {
		val k = kept.filter { it.origin == origin && it.series in ids }
		val q = queue.filter { it.origin == origin && it.series in ids }
		kept.removeAll(k.toSet())
		queue.removeAll(q.toSet())
		series.removeAll { it.origin == origin && it.id in ids }
		return Removed(k, q)
	}

	/**
	 * STOP AND REMOVE, for one series: its waiting items leave the queue, and
	 * what was kept since it was last picked goes too. What was kept before
	 * that pick stays.
	 */
	fun stop(origin: String, seriesId: Long): Removed {
		val s = seriesOf(origin, seriesId) ?: return Removed(emptyList(), emptyList())
		val q = queue.filter { it.origin == origin && it.series == seriesId }
		val k = kept.filter { it.origin == origin && it.series == seriesId && it.keptAt >= s.pickedAt }
		queue.removeAll(q.toSet())
		kept.removeAll(k.toSet())
		s.whole = false
		tidy()
		return Removed(k, q)
	}

	/** A series with nothing kept, nothing queued and nothing followed is forgotten. */
	private fun tidy() {
		series.removeAll { s ->
			!s.whole && kept.none { it.origin == s.origin && it.series == s.id } &&
				queue.none { it.origin == s.origin && it.series == s.id }
		}
	}

	/** On start, against the disk: a kept item whose folder is gone is no longer kept. */
	fun reconcile(onDisk: (Kept) -> Boolean): List<Kept> {
		val missing = kept.filter { !onDisk(it) }
		kept.removeAll(missing.toSet())
		tidy()
		return missing
	}

	// ---- controls ----------------------------------------------------------------------------

	fun pause(origin: String, seriesId: Long?) {
		if (seriesId == null) paused = true else seriesOf(origin, seriesId)?.paused = true
	}

	fun resume(origin: String, seriesId: Long?) {
		if (seriesId == null) {
			paused = false
			for (s in series) s.paused = false
		} else seriesOf(origin, seriesId)?.paused = false
	}

	/** TRY AGAIN: the failed items (of one series, or all) go back in line, their tries fresh. */
	fun retry(origin: String, seriesId: Long?) {
		for (q in queue)
			if (q.failed && (seriesId == null || (q.origin == origin && q.series == seriesId))) {
				q.failed = false
				q.tries = 0
				q.nextAt = 0
			}
	}

	// ---- the pages' answers ------------------------------------------------------------------

	private fun queueJson(network: String): JSONObject {
		val open = queue.filter { !it.failed }
		val empty = open.isEmpty()
		return JSONObject()
			.put("items", if (empty) 0 else batch.items)
			.put("done", if (empty) 0 else batch.done)
			.put("bytes", if (empty) 0 else batch.bytes)
			.put("doneBytes", if (empty) 0 else batch.doneBytes)
			.put("series", open.map { it.origin to it.series }.toSet().size)
			.put("paused", paused)
			.put("waiting", if (empty) JSONObject.NULL else (waiting ?: JSONObject.NULL))
			.put("failed", queue.count { it.failed })
			.put("network", network)
	}

	private fun meter(o: JSONObject, free: Long, network: String): JSONObject =
		o.put("limit", limit)
			.put("reserve", RESERVE)
			.put("kept", keptBytes())
			.put("free", free)
			.put("data", data)
			.put("queue", queueJson(network))

	/** Progress of the item being copied: its key ([keyOf]) and how much of it is in, 0..1. */
	data class Progress(val key: String, val share: Double)

	/**
	 * `keepState(origin)`: the meter and the queue, for every computer, and
	 * this computer's series item by item, for its series screen and library.
	 */
	fun stateJson(origin: String, free: Long, network: String, progress: Progress?): String {
		val out = meter(JSONObject(), free, network)
		val all = JSONObject()
		for (s in series.filter { it.origin == origin }) {
			val items = JSONObject()
			val held = paused || s.paused
			for (k in kept.filter { it.origin == origin && it.series == s.id }) {
				val o = JSONObject().put("s", "kept")
				val again = queuedOf(origin, s.id, k.id)
				if (again != null) {
					val key = keyOf(origin, s.id, k.id)
					o.put("newer", if (progress?.key == key) progress.share else -1)
				}
				items.put(k.id.toString(), o)
			}
			for (q in queue.filter { it.origin == origin && it.series == s.id && !it.recopy }) {
				val key = keyOf(origin, s.id, q.id)
				val o =
					when {
						q.failed -> JSONObject().put("s", "failed").put("r", q.reason ?: REASON_ERROR)
						progress?.key == key -> JSONObject().put("s", "copying").put("p", progress.share)
						held -> JSONObject().put("s", "paused")
						else -> JSONObject().put("s", "waiting")
					}
				items.put(q.id.toString(), o)
			}
			all.put(s.id.toString(), seriesJson(s).put("items", items))
		}
		return out.put("series", all).toString()
	}

	private fun seriesJson(s: Series): JSONObject {
		val k = kept.filter { it.origin == s.origin && it.series == s.id }
		val open = queue.any { it.origin == s.origin && it.series == s.id && !it.failed }
		return JSONObject()
			.put("whole", s.whole)
			.put("paused", s.paused)
			.put("kept", k.size)
			.put("bytes", k.sumOf { it.bytes })
			.put("read", k.count { it.read })
			.put("queued", if (open) s.batch.items else 0)
			.put("done", if (open) s.batch.done else 0)
			.put("qBytes", if (open) s.batch.bytes else 0)
			.put("qDone", if (open) s.batch.doneBytes else 0)
			.put("failed", queue.count { it.origin == s.origin && it.series == s.id && it.failed })
	}

	/** `keepList()`: ON THIS PHONE, every computer's series, largest first. */
	fun listJson(free: Long, network: String): String {
		val out = meter(JSONObject(), free, network)
		val rows = JSONArray()
		val sorted =
			series.sortedWith(
				compareByDescending<Series> { s -> kept.filter { it.origin == s.origin && it.series == s.id }.sumOf { it.bytes } }
					.thenBy { it.title }
			)
		for (s in sorted)
			rows.put(
				seriesJson(s)
					.put("origin", s.origin)
					.put("server", s.server)
					.put("id", s.id)
					.put("title", s.title)
					.put("kind", s.kind)
					.put("unit", s.unit)
			)
		return out.put("series", rows).toString()
	}

	/** `keepSettings()`. */
	fun settingsJson(): String = JSONObject().put("limit", limit).put("data", data).toString()

	/** `keepSet(name, value)`; answers whether anything changed. Only the offered values are taken. */
	fun set(name: String, value: String): Boolean =
		when (name) {
			"limit" -> {
				val v = value.toLongOrNull()
				if (v != null && v in LIMITS && v != limit) {
					limit = v
					true
				} else false
			}
			"data" ->
				if (value in setOf(DATA_NO, DATA_CHAPTERS, DATA_ALL) && value != data) {
					data = value
					true
				} else false
			else -> false
		}

	// ---- saving --------------------------------------------------------------------------------

	fun toJson(): String {
		val o = JSONObject()
			.put("v", 1)
			.put("limit", limit)
			.put("data", data)
			.put("paused", paused)
			.put("dataOnce", dataOnce)
			.put("batch", batchJson(batch))
		o.put(
			"series",
			JSONArray(
				series.map {
					JSONObject()
						.put("origin", it.origin)
						.put("id", it.id)
						.put("title", it.title)
						.put("kind", it.kind)
						.put("unit", it.unit)
						.put("server", it.server)
						.put("whole", it.whole)
						.put("paused", it.paused)
						.put("pickedAt", it.pickedAt)
						.put("batch", batchJson(it.batch))
				}
			)
		)
		o.put(
			"kept",
			JSONArray(
				kept.map {
					JSONObject()
						.put("origin", it.origin)
						.put("series", it.series)
						.put("id", it.id)
						.put("version", it.version)
						.put("bytes", it.bytes)
						.put("label", it.label)
						.put("read", it.read)
						.put("keptAt", it.keptAt)
						.put("entries", JSONArray(it.entries))
				}
			)
		)
		o.put(
			"queue",
			JSONArray(
				queue.map {
					JSONObject()
						.put("origin", it.origin)
						.put("series", it.series)
						.put("unit", it.unit)
						.put("plan", planJson(it.plan))
						.put("recopy", it.recopy)
						.put("tries", it.tries)
						.put("nextAt", it.nextAt)
						.put("reason", it.reason ?: JSONObject.NULL)
						.put("failed", it.failed)
						.also { o -> it.plan.fetch?.let { f -> o.put("local", fetchJson(f)) } }
				}
			)
		)
		return o.toString()
	}

	companion object {
		/** Decimal, as every size on screen is said (formatBytes, Android's Formatter): 16 GB reads 16 GB. */
		const val GB = 1_000_000_000L

		/** LIMIT's choices: 4, 8, 16, 32 GB, or 0 for NONE. */
		val LIMITS = setOf(4 * GB, 8 * GB, 16 * GB, 32 * GB, 0L)
		const val DEFAULT_LIMIT = 16 * GB

		/** What the app always leaves free on the phone, whatever the limit. */
		const val RESERVE = 2 * GB

		const val DATA_NO = "no"
		const val DATA_CHAPTERS = "chapters"
		const val DATA_ALL = "all"

		const val NET_WIFI = "wifi"
		const val NET_DATA = "data"
		const val NET_NONE = "none"

		const val UNIT_EPISODE = "episode"
		const val UNIT_CHAPTER = "chapter"

		/** LOCAL's items' [Queued.origin]: no address of a computer's ([Address.originOf]) can be this word. */
		const val LOCAL = "local"

		const val WAIT_WIFI = "wifi"
		const val WAIT_LIMIT = "limit"
		const val WAIT_FULL = "full"
		const val WAIT_OFFLINE = "offline"
		const val WAIT_PAUSED = "paused"

		/** A failure's wait before its next try: not a band of its own. */
		const val WAIT_RETRY = "retry"

		/** What is left waits for LOCAL's page ([needsApk]), or for the app to be in front ([needsCheck]). */
		const val WAIT_LOCAL = "local"

		const val REASON_OFFLINE = "offline"
		const val REASON_GONE = "gone"
		const val REASON_ERROR = "error"
		const val REASON_APK = "apk"
		const val REASON_CHECK = "check"

		/** The waits between tries: 30 s, then 2 min; the third failure is final. */
		val BACKOFF_MS = longArrayOf(30_000, 120_000)

		/** `which` for a whole series. */
		const val ALL = "all"

		/** `which` for what was read. */
		const val READ = "read"

		fun keyOf(origin: String, series: Long, id: Long) = "$origin|$series|$id"

		/** A file's name in the item folder: plain, never a path, never the record's own. */
		private val NAME = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")

		fun safeName(name: String): Boolean = NAME.matches(name) && name != ITEM_RECORD && !name.contains("..")

		/** The record written last in an item's folder, K2's to serve from. */
		const val ITEM_RECORD = "item.json"

		/** A path on the computer: absolute, same origin, never a scheme or another host. */
		fun safeUrl(url: String): Boolean = url.startsWith("/") && !url.startsWith("//") && !url.contains('\\')

		/**
		 * The computer's plan, or null for anything that is not one: a file whose
		 * name or address is unsafe makes the whole plan null rather than a plan
		 * with a hole in it.
		 */
		fun parsePlan(text: String?): SeriesPlan? =
			runCatching {
				val o = JSONObject(text ?: return null)
				val items = o.getJSONArray("items")
				SeriesPlan(
					o.getLong("id"),
					o.optString("title"),
					o.optString("kind"),
					o.optString("unit", "chapter"),
					(0 until items.length()).map { planOf(items.getJSONObject(it)) ?: return null }
				)
			}.getOrNull()

		private fun planOf(o: JSONObject): Plan? {
			val files = o.getJSONArray("files")
			val refs =
				(0 until files.length()).map {
					val f = files.getJSONObject(it)
					val ref = FileRef(f.getString("url"), f.getString("as"))
					if (!safeUrl(ref.url) || !safeName(ref.name)) return null
					ref
				}
			if (refs.isEmpty() || refs.map { it.name }.toSet().size != refs.size) return null
			val entries = o.optJSONArray("entries")
			return Plan(
				o.getLong("id"),
				if (entries == null) listOf(o.getLong("id")) else (0 until entries.length()).map { entries.getLong(it) },
				o.optString("label"),
				o.optString("version"),
				o.optLong("bytes", -1),
				o.optBoolean("read", false),
				refs
			)
		}

		fun planJson(p: Plan): JSONObject =
			JSONObject()
				.put("id", p.id)
				.put("entries", JSONArray(p.entries))
				.put("label", p.label)
				.put("version", p.version)
				.put("bytes", p.bytes)
				.put("read", p.read)
				.put("files", JSONArray(p.files.map { JSONObject().put("url", it.url).put("as", it.name) }))

		private fun fetchJson(f: Fetch): JSONObject =
			JSONObject().put("path", f.path).put("head", f.head).put("body", f.body).put("info", f.info).put("stamp", f.stamp)

		/**
		 * One chapter of LOCAL's, as its page says it or as it was saved: null for
		 * one with no place of its own, whose path is not one LOCAL may write.
		 */
		fun localPlan(o: JSONObject): Plan? {
			val id = o.optLong("id", 0)
			val path = o.optString("path")
			if (id <= 0 || !LocalFiles.safe(path)) return null
			val fetch = Fetch(path, o.optString("head"), o.optString("body"), o.optString("info"), o.optString("stamp"))
			return Plan(id, listOf(id), "", "", o.optLong("bytes", -1), false, emptyList(), fetch)
		}

		private fun batchJson(b: Batch) =
			JSONObject().put("items", b.items).put("done", b.done).put("bytes", b.bytes).put("doneBytes", b.doneBytes)

		private fun batchOf(o: JSONObject?) =
			Batch(o?.optInt("items") ?: 0, o?.optInt("done") ?: 0, o?.optLong("bytes") ?: 0, o?.optLong("doneBytes") ?: 0)

		/** What [toJson] wrote, or an empty queue for anything unreadable: a broken save never stops the app. */
		fun fromJson(text: String?): KeepQueue {
			val q = KeepQueue()
			if (text.isNullOrBlank()) return q
			runCatching {
				val o = JSONObject(text)
				q.limit = o.optLong("limit", DEFAULT_LIMIT).takeIf { it in LIMITS } ?: DEFAULT_LIMIT
				q.data = o.optString("data", DATA_NO)
				q.paused = o.optBoolean("paused")
				q.dataOnce = o.optBoolean("dataOnce")
				val b = batchOf(o.optJSONObject("batch"))
				q.batch.items = b.items
				q.batch.done = b.done
				q.batch.bytes = b.bytes
				q.batch.doneBytes = b.doneBytes
				val ss = o.optJSONArray("series") ?: JSONArray()
				for (i in 0 until ss.length()) {
					val s = ss.getJSONObject(i)
					q.series +=
						Series(
							s.getString("origin"),
							s.getLong("id"),
							s.optString("title"),
							s.optString("kind"),
							s.optString("unit"),
							s.optString("server"),
							s.optBoolean("whole"),
							s.optBoolean("paused"),
							s.optLong("pickedAt"),
							batchOf(s.optJSONObject("batch"))
						)
				}
				val ks = o.optJSONArray("kept") ?: JSONArray()
				for (i in 0 until ks.length()) {
					val k = ks.getJSONObject(i)
					val e = k.optJSONArray("entries") ?: JSONArray()
					q.kept +=
						Kept(
							k.getString("origin"),
							k.getLong("series"),
							k.getLong("id"),
							k.optString("version"),
							k.optLong("bytes"),
							k.optString("label"),
							k.optBoolean("read"),
							k.optLong("keptAt"),
							(0 until e.length()).map { e.getLong(it) }
						)
				}
				val qs = o.optJSONArray("queue") ?: JSONArray()
				for (i in 0 until qs.length()) {
					val e = qs.getJSONObject(i)
					// A chapter of LOCAL's is a plan with no files beside `local`. An app
					// from before it reads such a plan as none, passes it, and keeps the
					// rest of the queue: that is why it is written so.
					val said = e.getJSONObject("plan")
					val local = e.optJSONObject("local")
					val plan =
						(if (local == null) planOf(said)
						else localPlan(JSONObject(local.toString()).put("id", said.optLong("id")).put("bytes", said.optLong("bytes", -1))))
							?: continue
					q.queue +=
						Queued(
							e.getString("origin"),
							e.getLong("series"),
							e.optString("unit"),
							plan,
							e.optBoolean("recopy"),
							e.optInt("tries"),
							e.optLong("nextAt"),
							if (e.isNull("reason")) null else e.optString("reason"),
							e.optBoolean("failed")
						)
				}
			}
			return q
		}
	}
}
