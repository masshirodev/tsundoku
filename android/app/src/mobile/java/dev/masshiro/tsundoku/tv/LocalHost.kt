package dev.masshiro.tsundoku.tv

import android.app.Activity
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import tsundoku.android.AndroidEngine
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future

/** The phone and tablet app's LOCAL. */
fun localLibrary(activity: Activity): LocalLibrary? = LocalHost(activity)

/**
 * LOCAL on the phone and tablet (LocalLibrary says what it is): the web
 * edition's build from the APK's assets at [LocalSite.ORIGIN], its site
 * requests through [NativeFetch], and its ENGINE_URL answered by the app's
 * own engine (tsundoku-engine's Android target, [AndroidEngine]). What the
 * spike (c1190, c1192) ran from a launcher entry of its own, LocalActivity,
 * now inside the one activity, so LOCAL is a library SERVERS switches to
 * like any computer's (c1195).
 */
private class LocalHost(private val activity: Activity) : LocalLibrary {
	override val origin: String = LocalSite.ORIGIN

	private val main = Handler(Looper.getMainLooper())

	/** The engine's and the fetcher's calls: each can wait on the network. */
	private val work: ExecutorService = Executors.newFixedThreadPool(8)

	/** The engine's one start; every engine call waits on it. */
	@Volatile private var engine: Future<String>? = null

	/** The build this APK carries (build-web's `_app/version.json`), "" if it cannot be read. */
	private val apkBuild by lazy {
		runCatching {
			JSONObject(activity.assets.open("web/_app/version.json").bufferedReader().readText()).getString("version")
		}.getOrDefault("")
	}

	/** A stale build is dropped once per activity, never in a loop. */
	private var reloadedForBuild = false

	override fun respond(url: Uri): WebResourceResponse? = LocalSite.respond(activity.assets, url)

	override fun attach(web: WebView) {
		// LOCAL's service worker fetches its own scripts and the build's files
		// through this client, not the WebView's: without it they would go to
		// the network at a host that can never resolve.
		if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
			ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(
				object : ServiceWorkerClientCompat() {
					override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? =
						respond(request.url)
				}
			)
		} else {
			Log.w(LOG, "no service worker interception on this WebView: LOCAL cannot start")
		}
		if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
			Log.w(LOG, "no web message listener on this WebView: LOCAL has no engine and no fetcher")
			return
		}
		// Numbered calls from LOCAL's page (web/app-bridge.js), plain text:
		// "<id>\u0001<op>\u0001<arg>…", answered "<id>\u0001<answer>". Its
		// origin rule is LOCAL's alone, fixed for the app's life as LOCAL's
		// origin is: a computer's page never gets this object.
		WebViewCompat.addWebMessageListener(web, NAME, setOf(origin)) { _, message, _, isMainFrame, reply ->
			if (!isMainFrame) return@addWebMessageListener
			val parts = (message.data ?: "").split(SEP)
			val id = parts.getOrElse(0) { "0" }
			fun arg(i: Int) = parts.getOrElse(i) { "" }
			fun answer(text: String) = main.post { reply.postMessage(id + SEP + text) }
			when (arg(1)) {
				"engine" ->
					work.execute {
						startEngine().get()
						val frame = AndroidEngine.handle(arg(2), arg(3))
						// A 500's body is the engine's stack trace: logged, for the log reader.
						if (frame.startsWith("500")) Log.w(LOG, "engine 500 for ${arg(2).lineSequence().take(2).joinToString(" ")}: ${trace(frame)}")
						answer(frame)
					}
				"fetch" -> work.execute { answer(NativeFetch.answer(arg(2), arg(3))) }
				else -> answer("")
			}
		}
	}

	override fun loading() {
		startEngine()
	}

	/** Starts the engine once, off the UI thread; its /image/ and /video/ URLs name [ENGINE_ORIGIN]. */
	@Synchronized
	private fun startEngine(): Future<String> =
		engine ?: work.submit<String> {
			val said = AndroidEngine.start(activity.application, File(activity.filesDir, "engine"), ENGINE_ORIGIN)
			Log.i(LOG, "engine $said")
			said
		}.also { engine = it }

	/**
	 * After an APK update the first start runs the build the service worker
	 * kept, not the APK's: a browser fetches a new worker only after the old
	 * one has answered the page (doc/WEB-EDITION.md, "A new build"). The app
	 * knows which build it carries, so a stale one is dropped at once: the
	 * worker unregistered (the library is in OPFS, not in its caches) and the
	 * page loaded again, as a first visit. Read once the page has booted.
	 */
	override fun loaded(web: WebView) {
		if (reloadedForBuild || apkBuild.isEmpty()) return
		watchBoot(web, SystemClock.uptimeMillis())
	}

	private fun watchBoot(web: WebView, since: Long) {
		web.evaluateJavascript(BOOT_JS) { raw ->
			val said = raw?.trim('"').orEmpty()
			when {
				said.startsWith("ready ") -> {
					val running = said.removePrefix("ready ")
					if (running.isNotEmpty() && running != apkBuild && !reloadedForBuild) {
						reloadedForBuild = true
						Log.i(LOG, "stale build $running, the APK carries $apkBuild: dropping the service worker")
						web.evaluateJavascript(DROP_WORKER_JS, null)
					}
				}
				SystemClock.uptimeMillis() - since < BOOT_WAIT_MS -> main.postDelayed({ watchBoot(web, since) }, 100)
			}
		}
	}

	override fun close() {
		work.shutdownNow()
	}

	private fun trace(frame: String): String {
		val body = frame.substringAfter("\n\n", "")
		return runCatching { String(Base64.decode(body, Base64.DEFAULT)) }.getOrDefault(body).take(4000)
	}

	companion object {
		/** `adb logcat -s TsundokuLocal`: LOCAL's engine, its builds, a WebView that cannot run it. */
		private const val LOG = "TsundokuLocal"

		/** The object web/app-bridge.js looks for. */
		private const val NAME = "tsundokuNative"

		private const val SEP = "\u0001"

		/** Where the server's engine client looks for the engine: web/engine-port.js's ENGINE_ORIGIN. */
		private const val ENGINE_ORIGIN = "http://engine.tsundoku.invalid"

		/** How long a page has to boot before its build is not asked about. */
		private const val BOOT_WAIT_MS = 60_000L

		/** "ready <build>" once web/boot.js has handed over, else what it says so far. */
		private const val BOOT_JS =
			"(function(){var d=document.documentElement&&document.documentElement.dataset;if(!d)return '';return d.webBoot==='ready'?'ready '+(d.webBuild||''):(d.webBoot||'')})()"

		private const val DROP_WORKER_JS =
			"navigator.serviceWorker.getRegistrations().then(function(rs){return Promise.all(rs.map(function(r){return r.unregister()}))}).then(function(){location.reload()})"
	}
}
