package dev.masshiro.tsundoku.tv

import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import android.webkit.ValueCallback
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/** The phone and tablet app's LOCAL. */
fun localLibrary(activity: ComponentActivity): LocalLibrary? = LocalHost(activity)

/**
 * LOCAL on the phone and tablet (LocalLibrary says what it is): the web
 * edition's build from the APK's assets at [LocalSite.ORIGIN], its site
 * requests through [NativeFetch], and its ENGINE_URL answered by the app's
 * own engine, in a process of its own ([LocalEngine]). What the
 * spike (c1190, c1192) ran from a launcher entry of its own, LocalActivity,
 * now inside the one activity, so LOCAL is a library SERVERS switches to
 * like any computer's (c1195).
 */
private class LocalHost(private val activity: ComponentActivity) : LocalLibrary {
	override val origin: String = LocalSite.ORIGIN

	private val main = Handler(Looper.getMainLooper())
	private val keeper by lazy { PhoneKeeper.of(activity) }

	/** The engine's and the fetcher's calls: each can wait on the network. */
	private val work: ExecutorService = Executors.newFixedThreadPool(8)

	/** The page's calls to the engine: nobody waits for them once the page has gone. */
	private val calls = OpenCalls()

	/** The build this APK carries (build-web's `_app/version.json`), "" if it cannot be read. */
	private val apkBuild by lazy {
		runCatching {
			JSONObject(activity.assets.open("web/_app/version.json").bufferedReader().readText()).getString("version")
		}.getOrDefault("")
	}

	/** A stale build is dropped once per activity, never in a loop. */
	private var reloadedForBuild = false

	override fun respond(url: Uri): WebResourceResponse? = LocalSite.respond(activity.assets, url)

	/** A library file on its way out of the page (LibrarySave.kt). */
	private val save by lazy { LibrarySaver(activity) }

	/** The phone's sheet for a page's file input (FileChooser.kt). */
	private val choose by lazy { FileChooser(activity) }

	override fun chooseFile(callback: ValueCallback<Array<Uri>>, several: Boolean): Boolean {
		// Several files, or a folder: not here yet (doc/PARITY.md).
		if (several) return false
		choose.ask(callback)
		return true
	}

	override fun attach(web: WebView) {
		save.start()
		choose.start()
		CheckDesk.on(CheckDesk.Stage(activity, web))
		// LOCAL's service worker fetches its own scripts and the build's files
		// through this client, not the WebView's: without it they would go to
		// the network at a host that can never resolve.
		if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
			ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(
				object : ServiceWorkerClientCompat() {
					override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? =
						respond(request.url) ?: refusal().takeIf {
							// A site's check may be in this profile too (checkWebView).
							CheckRules.refusesWorker(request.url.toString(), request.requestHeaders.orEmpty(), computers())
						}
				}
			)
		} else {
			Log.w(LOG, "no service worker interception on this WebView: LOCAL cannot start")
		}
		if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
			Log.w(LOG, "no web message listener on this WebView: LOCAL has no engine and no fetcher, and a computer's page no way to save a file")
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
						val frame = LocalEngine.handle(activity.application, arg(2), arg(3), calls)
						// A 500's body is the engine's stack trace: logged, for the log reader.
						if (frame.startsWith("500")) Log.w(LOG, "engine 500 for ${arg(2).lineSequence().take(2).joinToString(" ")}: ${trace(frame)}")
						answer(frame)
					}
				"fetch" -> work.execute { answer(NativeFetch.answer(arg(2), arg(3))) }
				// THIS PHONE's own downloads (doc/OFFLINE.md, "Downloaded on this
				// phone"; web/phone-files.js): the queue and the files are the
				// keeper's, which goes on without this activity.
				"queue" -> {
					if (arg(3) == "1") main.post { askToNotify(activity) }
					work.execute { answer(said { keeper.localQueue(arg(2)) }) }
				}
				"queue-control" ->
					work.execute {
						val ids = arg(3).split(',').mapNotNull { it.toLongOrNull() }
						answer(said { keeper.localControl(arg(2), ids) })
					}
				"files" -> work.execute { answer(said { keeper.localList() }) }
				"file-read" ->
					work.execute {
						answer(
							said {
								val bytes = keeper.localRead(arg(2), arg(3).toLongOrNull() ?: -1, arg(4).toLongOrNull() ?: -1)
								if (bytes == null) "ERR gone" else Base64.encodeToString(bytes, Base64.NO_WRAP)
							}
						)
					}
				// SAVE THIS LIBRARY (doc/LIBRARY-FILE.md, "THIS PHONE"), and any
				// file the page saves: it waits for each answer before the next call.
				in SaveDoor.OPS -> saveCall(arg(1), ::arg, ::answer)
				"file-remove" -> work.execute { answer(said { if (keeper.localRemove(arg(2))) "1" else "ERR not removed" }) }
				else -> answer("")
			}
		}
		openSaveDoor(web)
	}

	/**
	 * The six save calls, from LOCAL's page or through the door a paired
	 * computer's page has (SaveDoor.kt): one saver, one save at a time.
	 */
	private fun saveCall(op: String, arg: (Int) -> String, answer: (String) -> Unit) {
		when (op) {
			"save-about" -> save.on { answer(said { save.about() }) }
			"save-begin" -> save.on { answer(said { save.pieces.begin() }) }
			"save-piece" -> save.on { answer(said { save.pieces.piece(arg(2), arg(3).toIntOrNull() ?: -1, Base64.decode(arg(4), Base64.DEFAULT)) }) }
			"save-done" -> save.on { answer(said { save.pieces.done(arg(2), arg(3).toIntOrNull() ?: -1) }) }
			"save-sheet" -> save.ask(arg(2), arg(3), answer)
			"save-drop" -> save.on { answer(said { save.pieces.drop(arg(2)) }) }
			else -> answer("")
		}
	}

	/**
	 * A paired computer's page's way out for a file (SaveDoor.kt). Its origin
	 * rule is every origin, since the computers change while the app runs, so
	 * each message is guarded as it comes, the list read then. A sub-frame is
	 * answered nothing, as on LOCAL's listener; anything else refused gets the
	 * empty answer, which the page reads as a failure rather than waiting on.
	 * The user agent says the door is here only once it is, so a server offers
	 * SAVE to this app and not to an older one or a WebView without listeners.
	 */
	private fun openSaveDoor(web: WebView) {
		WebViewCompat.addWebMessageListener(web, SaveDoor.NAME, setOf("*")) { _, message, sourceOrigin, isMainFrame, reply ->
			if (!isMainFrame) return@addWebMessageListener
			val parts = (message.data ?: "").split(SEP)
			val id = parts.getOrElse(0) { "0" }
			fun arg(i: Int) = parts.getOrElse(i) { "" }
			fun answer(text: String) = main.post { reply.postMessage(id + SEP + text) }
			if (!SaveDoor.lets(arg(1), sourceOrigin.toString(), isMainFrame, origin) { computerOrigins() }) {
				Log.w(LOG, "a save call refused from ${sourceOrigin.host ?: "a page with no host"}")
				answer("")
				return@addWebMessageListener
			}
			saveCall(arg(1), ::arg, ::answer)
		}
		web.settings.userAgentString = web.settings.userAgentString + " " + SaveDoor.AGENT_WORD
	}

	/** The hosts of the computers the app is paired with, whose own pages may have a service worker. */
	private fun computers() = Servers(PrefsKeyValue(activity)).all().mapNotNull { Uri.parse(it.origin).host }

	/** The paired computers' origins as they are now, never kept: one forgotten is refused from its next call. */
	private fun computerOrigins() = Servers(PrefsKeyValue(activity)).all().map { it.origin }

	/** An answer of the keeper's, or that there was none: the page waits on every call it makes. */
	private fun said(call: () -> String): String =
		runCatching(call).getOrElse {
			Log.w(LOG, "a call of LOCAL's failed: ${it.javaClass.simpleName}")
			"ERR ${it.javaClass.simpleName}"
		}

	override fun loading() {
		work.execute { LocalEngine.warm(activity.application) }
	}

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
		save.close()
		choose.close()
		CheckDesk.off(activity)
		// The interrupt doesn't reach a call waiting on the engine's process; its end being closed does.
		work.shutdownNow()
		calls.close()
	}

	private fun trace(frame: String): String {
		val body = frame.substringAfter("\n\n", "")
		return runCatching { String(Base64.decode(body, Base64.DEFAULT)) }.getOrDefault(body).take(4000)
	}

	companion object {
		/** `adb logcat -s TsundokuLocal`: LOCAL's engine, its builds, a WebView that cannot run it. */
		private const val LOG = LocalEngine.LOG

		/** The object web/app-bridge.js looks for. */
		private const val NAME = "tsundokuNative"

		private const val SEP = "\u0001"

		/** How long a page has to boot before its build is not asked about. */
		private const val BOOT_WAIT_MS = 60_000L

		/** "ready <build>" once web/boot.js has handed over, else what it says so far. */
		private const val BOOT_JS =
			"(function(){var d=document.documentElement&&document.documentElement.dataset;if(!d)return '';return d.webBoot==='ready'?'ready '+(d.webBuild||''):(d.webBoot||'')})()"

		private const val DROP_WORKER_JS =
			"navigator.serviceWorker.getRegistrations().then(function(rs){return Promise.all(rs.map(function(r){return r.unregister()}))}).then(function(){location.reload()})"
	}
}
