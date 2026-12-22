package dev.masshiro.tsundoku.tv

import android.app.Application
import android.app.Service
import android.content.Intent
import android.os.Binder
import android.os.IBinder
import android.os.Parcel
import android.os.ParcelFileDescriptor
import android.os.RemoteException
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
import android.util.Log
import android.webkit.WebView
import okhttp3.OkHttp
import java.io.Closeable
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.Executors

/**
 * The process the engine and every extension run in (doc/ANDROID-EDITION.md,
 * "Trust"; the manifest names it `:engine`). Its WebView has a folder of its
 * own, so an extension's WebView and its CookieManager have a cookie jar that
 * is not the app's, where the paired computers' sign-ins are.
 *
 * Nothing here may make the app's own objects, whose files the app's process
 * writes: what the engine needs of the app it asks through [CheckAsk].
 */
class EngineService : Service() {
	override fun onCreate() {
		EngineProcess.open(application)
		super.onCreate()
	}

	override fun onBind(intent: Intent?): IBinder = EngineProcess.door(application)
}

private object EngineProcess {
	/** The folder is `app_webview_engine`, beside the app's `app_webview`. */
	private const val FOLDER = "engine"

	private var opened = false
	private var door: IBinder? = null

	/**
	 * What has to come before anything of an extension's or the engine's. Once a
	 * process, not once a service: Android keeps the process when the app's
	 * ends, and makes the service in it again, and the folder can't be named
	 * twice. A folder that can't be named ends the process: no extension runs
	 * beside the app's cookies.
	 */
	@Synchronized
	fun open(app: Application) {
		if (opened) return
		WebView.setDataDirectorySuffix(FOLDER)
		// OkHttp's list of public suffixes is one of the APK's assets, found through
		// a context its own start-up gives in the app's main process alone. Without
		// it every domain would be taken for a public suffix, and nothing says so.
		OkHttp.initialize(app)
		opened = true
	}

	@Synchronized
	fun door(app: Application): IBinder = door ?: EngineDoor(app).also { door = it }

	/** How often a call being served asks whether its caller is still there. */
	private const val LOOK_MS = 250L

	/** The calls this process serves, each interrupted once whoever asked it has gone: in this process alone. */
	val hangUps = HungUpWatch(LOOK_MS)
}

// ---- one call, over a socket pair ---------------------------------------------------------------------

private const val CALL = IBinder.FIRST_CALL_TRANSACTION
private const val OPEN = IBinder.FIRST_CALL_TRANSACTION
private const val THERE = IBinder.FIRST_CALL_TRANSACTION + 1
private const val MISSED = IBinder.FIRST_CALL_TRANSACTION + 2

private const val ENGINE = "dev.masshiro.tsundoku.engine"
private const val DESK = "dev.masshiro.tsundoku.checks"

private val threads = Executors.newCachedThreadPool()

/** One small transaction to [to]: [put] fills it, [take] reads its answer. */
private fun <T> transact(to: IBinder, name: String, code: Int, put: (Parcel) -> Unit, take: (Parcel) -> T): T {
	val data = Parcel.obtain()
	val reply = Parcel.obtain()
	try {
		data.writeInterfaceToken(name)
		put(data)
		if (!to.transact(code, data, reply, 0)) throw RemoteException("not understood")
		reply.readException()
		return take(reply)
	} finally {
		data.recycle()
		reply.recycle()
	}
}

/**
 * Hands [to] one end of a new socket pair, and talks over the other: [a] and [b]
 * go, and the answer comes back. Nothing is written before it was handed over,
 * so a transaction that failed is a call nobody had ([NeverSent]).
 */
private fun talk(to: IBinder, name: String, code: Int, also: IBinder?, a: String, b: String, calls: OpenCalls?): String {
	val (near, far) = ParcelFileDescriptor.createSocketPair()
	near.use {
		try {
			// This process's own copy of the far end goes at once: while it is open the
			// other process ending is not the end of what is read here.
			far.use {
				transact(to, name, code, { data ->
					far.writeToParcel(data, 0)
					data.writeStrongBinder(also)
				}, {})
			}
		} catch (e: Exception) {
			throw NeverSent(e)
		}
		val words = {
			val out = FileOutputStream(near.fileDescriptor)
			Crossing.write(out, a)
			Crossing.write(out, b)
			Crossing.read(FileInputStream(near.fileDescriptor))
		}
		// Closing a socket doesn't wake who reads it; shutting it down does.
		val hangUp = Closeable { Os.shutdown(near.fileDescriptor, OsConstants.SHUT_RDWR) }
		return calls?.during(hangUp, words) ?: words()
	}
}

/**
 * The other side of [talk], on a thread of its own: the transaction that brought
 * [end] has returned, since a process has few threads for those and a call can
 * wait minutes. [work] is told how to see that whoever asked has gone, once both
 * texts are read. Nothing thrown here leaves it: it would end the process, and
 * every other call in it. An answer to a caller that has gone fails to be
 * written, and is said as a call nobody waits for.
 */
private fun serve(end: ParcelFileDescriptor, work: (String, String, () -> Boolean) -> String) {
	threads.execute {
		try {
			end.use {
				val input = FileInputStream(end.fileDescriptor)
				val a = Crossing.read(input)
				val b = Crossing.read(input)
				Crossing.write(FileOutputStream(end.fileDescriptor), work(a, b) { hungUp(end) })
			}
		} catch (e: IOException) {
			Log.i(LocalEngine.LOG, "a call nobody waits for any more")
		} catch (e: Throwable) {
			Log.w(LocalEngine.LOG, "a call that could not be answered: ${e.javaClass.simpleName}")
		}
	}
}

private fun hungUp(end: ParcelFileDescriptor): Boolean =
	runCatching {
		val ask = StructPollfd().apply { fd = end.fileDescriptor }
		Os.poll(arrayOf(ask), 0)
		ask.revents.toInt() and (OsConstants.POLLHUP or OsConstants.POLLERR) != 0
	}.getOrDefault(false)

// ---- the app asks the engine --------------------------------------------------------------------------

@Volatile private var desk: DeskDoor? = null

private fun deskOf(app: Application): DeskDoor = desk ?: synchronized(threads) { desk ?: DeskDoor(app).also { desk = it } }

/**
 * One call to the engine behind [engine], from the app's process. The way back to
 * the app goes with each, so an engine that outlived the app it first served
 * asks the one that calls it now.
 */
fun callEngine(engine: IBinder, app: Application, head: String, body: String, calls: OpenCalls?): String =
	talk(engine, ENGINE, CALL, deskOf(app), head, body, calls)

/** The engine's process's door. */
private class EngineDoor(private val app: Application) : Binder() {
	override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
		if (code != CALL) return super.onTransact(code, data, reply, flags)
		data.enforceInterface(ENGINE)
		val end = ParcelFileDescriptor.CREATOR.createFromParcel(data)
		data.readStrongBinder()?.let { SourceChecks.ask = DeskThere(it) }
		// A caller that hung up (its page closed, its process ended) ends the call at its next step.
		serve(end) { head, body, gone -> EngineProcess.hangUps.during(gone) { EngineHere.handle(app, head, body) } }
		reply?.writeNoException()
		return true
	}
}

// ---- the engine asks the app --------------------------------------------------------------------------

/**
 * The app's process's door, for the engine's: [CheckAsk] and no more. An
 * extension has the engine's rights and can knock here itself.
 */
private class DeskDoor(private val app: Application) : Binder() {
	override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
		when (code) {
			OPEN -> {
				data.enforceInterface(DESK)
				val end = ParcelFileDescriptor.CREATOR.createFromParcel(data)
				serve(end) { url, userAgent, gone -> CheckDesk.open(app, url, userAgent, gone).said() }
				reply?.writeNoException()
			}
			THERE -> {
				data.enforceInterface(DESK)
				reply?.writeNoException()
				reply?.writeInt(if (CheckDesk.someoneThere()) 1 else 0)
			}
			MISSED -> {
				data.enforceInterface(DESK)
				val how = data.readString()
				Checks.Outcome.entries.firstOrNull { it.name == how }?.let(CheckDesk::missed)
				reply?.writeNoException()
			}
			else -> return super.onTransact(code, data, reply, flags)
		}
		return true
	}
}

/** The app's half, asked from the engine's process. An app that has gone has nobody there. */
private class DeskThere(private val to: IBinder) : CheckAsk {
	override fun open(url: String, userAgent: String): Passage =
		try {
			Passage.heard(talk(to, DESK, OPEN, null, url, userAgent, null))
		} catch (_: IOException) {
			Passage(Checks.Outcome.NOBODY)
		}

	override fun someoneThere(): Boolean = runCatching { transact(to, DESK, THERE, {}) { it.readInt() == 1 } }.getOrDefault(false)

	override fun missed(how: Checks.Outcome) {
		runCatching { transact(to, DESK, MISSED, { it.writeString(how.name) }, {}) }
	}
}

/** The app's half where the engine is in the app's own process. */
class DeskHere(private val app: Application) : CheckAsk {
	override fun open(url: String, userAgent: String) = CheckDesk.open(app, url, userAgent) { false }

	override fun someoneThere() = CheckDesk.someoneThere()

	override fun missed(how: Checks.Outcome) = CheckDesk.missed(how)
}
