package dev.masshiro.tsundoku.tv

import android.app.Application
import android.util.Log
import tsundoku.android.AndroidEngine
import java.io.File
import java.util.concurrent.FutureTask

/**
 * The app's own extension engine (doc/ANDROID-EDITION.md), started once a
 * process. LOCAL's page calls it ([LocalHost]), and so does a chapter being
 * downloaded ([PhoneKeeper]), which goes on when the activity has gone: the
 * start is nobody's but this object's, so whoever is first makes it and the
 * rest wait for it.
 */
object LocalEngine {
	private const val LOG = "TsundokuLocal"

	@Volatile private var started: FutureTask<String>? = null

	private fun startOf(app: Application): FutureTask<String> =
		started ?: synchronized(this) {
			started ?: FutureTask {
				AndroidEngine.start(app, File(app.filesDir, "engine"), LocalCopier.ENGINE_ORIGIN).also { Log.i(LOG, "engine $it") }
			}.also { started = it }
		}

	/** Starts it if it has not been, on this thread. */
	fun warm(app: Application) = startOf(app).run()

	/** One call, in the engine's frame, once it has started. Off the main thread: it can wait on a site. */
	fun handle(app: Application, head: String, body: String): String {
		startOf(app).apply { run() }.get()
		return AndroidEngine.handle(withoutUserAgent(head), body)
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
