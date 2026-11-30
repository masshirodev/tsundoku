package dev.masshiro.tsundoku.tv

import android.annotation.SuppressLint
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

/**
 * Spike (c1190, doc/ANDROID-EDITION.md): the web edition running inside the
 * app, server worker and SQLite on OPFS included, with no computer. It logs
 * what the spike measures under the tag `tsundoku-spike`: each start step
 * (`data-web-boot`) with the time since the activity was created, the page's
 * console, and a round trip over a web message listener.
 */
class LocalActivity : ComponentActivity() {
	private val tag = "tsundoku-spike"
	private val created = SystemClock.elapsedRealtime()
	private val main = Handler(Looper.getMainLooper())
	private lateinit var web: WebView
	private var lastBoot = ""
	private var bridgeMeasured = false

	private fun since() = SystemClock.elapsedRealtime() - created

	@SuppressLint("SetJavaScriptEnabled")
	override fun onCreate(savedInstanceState: Bundle?) {
		super.onCreate(savedInstanceState)
		WebView.setWebContentsDebuggingEnabled(true)
		Log.i(tag, "webview ${WebViewCompat.getCurrentWebViewPackage(this)?.versionName}")

		if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
			ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(
				object : ServiceWorkerClientCompat() {
					override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? =
						LocalSite.respond(assets, request.url)
				}
			)
		} else Log.w(tag, "no service worker interception on this WebView")

		web = WebView(this)
		setContentView(web)
		web.settings.javaScriptEnabled = true
		web.settings.domStorageEnabled = true
		web.settings.allowFileAccess = false
		web.webViewClient = object : WebViewClient() {
			override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
				LocalSite.respond(assets, request.url)
		}
		web.webChromeClient = object : WebChromeClient() {
			override fun onConsoleMessage(message: ConsoleMessage): Boolean {
				Log.i(tag, "console ${message.messageLevel()}: ${message.message()}")
				return true
			}
		}

		if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
			// An echo the page times (measureBridge), and one call into the
			// native engine, run off the main thread; a reply is sent on it.
			WebViewCompat.addWebMessageListener(web, "tsundokuNative", setOf(LocalSite.ORIGIN)) {
				_, message, _, isMainFrame, reply ->
				if (!isMainFrame) return@addWebMessageListener
				val data = message.data ?: ""
				if (data == "ext:popular") {
					Thread {
						val answer = ExtensionHost.popular(application)
						main.post { reply.postMessage(answer) }
					}.start()
				} else reply.postMessage(data)
			}
		} else Log.w(tag, "no web message listener on this WebView")

		Log.i(tag, "load at ${since()} ms")
		web.loadUrl(LocalSite.ORIGIN + "/")
		main.post(::watchBoot)
	}

	/** Logs each start step as it changes, until the app is ready. */
	private fun watchBoot() {
		web.evaluateJavascript("(document.documentElement && document.documentElement.dataset.webBoot) || ''") { raw ->
			val boot = raw.trim('"')
			if (boot != lastBoot) {
				lastBoot = boot
				Log.i(tag, "boot '$boot' at ${since()} ms")
			}
			if (boot == "ready") {
				waitForApp()
			} else main.postDelayed(::watchBoot, 50)
		}
	}

	/** SvelteKit's announcer is drawn once the first screen has hydrated. */
	private fun waitForApp() {
		web.evaluateJavascript("!!document.getElementById('svelte-announcer')") { raw ->
			if (raw == "true") {
				Log.i(tag, "app hydrated at ${since()} ms")
				if (!bridgeMeasured) {
					bridgeMeasured = true
					main.postDelayed(::measureBridge, 2000)
				}
			} else main.postDelayed(::waitForApp, 50)
		}
	}

	private fun measureBridge() {
		val script = """
			(async () => {
				const o = window.tsundokuNative;
				if (!o) return 'no bridge';
				const trip = (s) => new Promise((r) => { o.onmessage = (e) => r(e.data); o.postMessage(s); });
				for (let i = 0; i < 5; i++) await trip('warm');
				let t = performance.now();
				for (let i = 0; i < 100; i++) await trip('ping');
				const small = (performance.now() - t) / 100;
				// 1 MB of bytes as base64, as the engine frame carries a body.
				const big = 'QUJD'.repeat(1 << 18).slice(0, 1398104);
				t = performance.now();
				for (let i = 0; i < 10; i++) { const back = await trip(big); if (back.length !== big.length) return 'bad echo'; }
				const large = (performance.now() - t) / 10;
				console.log('SPIKE bridge: small ' + small.toFixed(3) + ' ms, 1 MB ' + large.toFixed(1) + ' ms');
				t = performance.now();
				const ext = await trip('ext:popular');
				return (performance.now() - t).toFixed(0) + ' ms ' + ext;
			})().then((r) => console.log('SPIKE extensions: ' + r), (e) => console.log('SPIKE failed: ' + e));
		""".trimIndent()
		web.evaluateJavascript(script, null)
	}

	override fun onDestroy() {
		web.destroy()
		super.onDestroy()
	}
}
