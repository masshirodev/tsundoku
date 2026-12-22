package dev.masshiro.tsundoku.tv

import android.app.Application
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Build
import android.os.IBinder
import android.util.Log
import tsundoku.android.AndroidEngine
import java.io.File
import java.util.concurrent.Executors

/**
 * Whether the engine and its extensions run in a process of their own
 * ([EngineService]). Before Android 9 (API 28) a second process could not have
 * a WebView folder of its own: it would share the app's, its cookies with it,
 * so there the engine stays in the app's process.
 */
fun engineApart(sdk: Int): Boolean = sdk >= 28

/**
 * The app's way to its own extension engine (doc/ANDROID-EDITION.md). LOCAL's
 * page calls it ([LocalHost]), and so does a chapter being downloaded
 * ([PhoneKeeper]), which goes on when the activity has gone: the connection is
 * nobody's but this object's, kept for as long as the app's process lives, and
 * made again by the next call when the engine's process has ended
 * ([EngineHolder]).
 */
object LocalEngine {
	/** `adb logcat -s TsundokuLocal`: LOCAL's log, the engine's process coming and going in it. */
	const val LOG = "TsundokuLocal"

	/** How long Android has to start the engine's process. */
	private const val WAIT_MS = 30_000L

	@Volatile private var holder: EngineHolder<IBinder>? = null

	private fun holderOf(app: Application): EngineHolder<IBinder> =
		holder ?: synchronized(this) {
			holder ?: EngineHolder<IBinder>(WAIT_MS, { bind(app, it) }, { unbind(app, it) }).also { holder = it }
		}

	/** Starts it if it has not been, and waits. Off the main thread. Never throws: [handle] doesn't. */
	fun warm(app: Application) {
		handle(app, "", "")
	}

	/**
	 * One call, in the engine's frame, once it has started. Off the main thread:
	 * it can wait on a site. [calls] lets whoever asked stop waiting.
	 *
	 * Never throws, on either path: LOCAL's page and [warm] call it on an
	 * executor's thread, where a throw reaches Android's default handler and
	 * ends the app. A caller interrupted while it waits (its page closed) is
	 * answered [EngineHolder.LEFT]; anything else that went wrong is an engine
	 * that is down ([EngineHolder.ABSENT]). An `Error` is not caught.
	 */
	fun handle(app: Application, head: String, body: String, calls: OpenCalls? = null): String {
		val said = withoutUserAgent(head)
		return try {
			if (engineApart(Build.VERSION.SDK_INT)) {
				holderOf(app).call { callEngine(it, app, said, body, calls) }
			} else {
				SourceChecks.ask = DeskHere(app)
				EngineHere.handle(app, said, body)
			}
		} catch (_: InterruptedException) {
			Thread.currentThread().interrupt()
			EngineHolder.LEFT
		} catch (e: Exception) {
			// Its class alone: a message could carry a call's words.
			Log.w(LOG, "the engine could not be asked: ${e.javaClass.simpleName}")
			EngineHolder.ABSENT
		}
	}

	private fun bind(app: Application, attempt: EngineHolder.Attempt<IBinder>): Boolean {
		val connection =
			object : ServiceConnection {
				override fun onServiceConnected(name: ComponentName, binder: IBinder) {
					Log.i(LOG, "the engine's process is there")
					attempt.connected(binder)
				}

				override fun onServiceDisconnected(name: ComponentName) = over("ended")

				override fun onBindingDied(name: ComponentName) = over("is no longer bound")

				override fun onNullBinding(name: ComponentName) = over("answers nobody")

				private fun over(how: String) {
					Log.w(LOG, "the engine's process $how")
					attempt.ended()
				}
			}
		attempt.handle = connection
		return app.bindService(Intent(app, EngineService::class.java), connection, Context.BIND_AUTO_CREATE)
	}

	private fun unbind(app: Application, attempt: EngineHolder.Attempt<IBinder>) {
		// Refused when there was nothing bound, which is what is wanted.
		runCatching { app.unbindService(attempt.handle as ServiceConnection) }
	}

	/**
	 * A call's frame with no User-Agent. The server names a desktop browser with
	 * each, and the engine takes that for the name a source with none of its own
	 * goes out by. Here that is the WebView's: a site's browser check lets in
	 * the browser that passed it, under the name it passed with.
	 */
	fun withoutUserAgent(head: String): String =
		head.split('\n').filterIndexed { i, line -> i < 2 || !line.substringBefore(':').trim().equals("user-agent", true) }.joinToString("\n")
}

/**
 * The engine itself, in the process this runs in: its own, or the app's where
 * [engineApart] says so. Started by the first call on a thread of its own, the
 * rest waiting for it, and started again by the next call when it failed
 * ([StartOnce]).
 */
object EngineHere {
	/** The start's own thread: a caller's can be interrupted, and a start cut midway would fail for everybody. */
	private val starter = Executors.newSingleThreadExecutor()

	@Volatile private var once: StartOnce? = null

	private fun onceOf(app: Application): StartOnce =
		once ?: synchronized(this) {
			once ?: StartOnce({ starter.execute(it) }, { start(app) }, ::startedWell).also { once = it }
		}

	/** The engine's answer, said in the log: a failure's is its stack trace, never a call's words. */
	private fun start(app: Application): String {
		val said =
			try {
				AndroidEngine.start(app, File(app.filesDir, "engine"), LocalCopier.ENGINE_ORIGIN)
			} catch (e: Throwable) {
				Log.w(LocalEngine.LOG, "the engine did not start: ${e.javaClass.simpleName}")
				throw e
			}
		if (startedWell(said)) Log.i(LocalEngine.LOG, "engine $said") else Log.w(LocalEngine.LOG, "the engine did not start: $said")
		return said
	}

	/** One call; one with no head only starts the engine. `ERR` when the engine did not start, or the caller stopped waiting. */
	fun handle(app: Application, head: String, body: String): String {
		onceOf(app).await()?.let { return it }
		return if (head.isEmpty()) "" else AndroidEngine.handle(head, body)
	}
}
