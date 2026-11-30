package dev.masshiro.tsundoku.tv

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.File

/**
 * Spike (c1190, doc/ANDROID-EDITION.md): the web edition running inside the
 * app, server worker and SQLite on OPFS included, with no computer. It
 * records what the spike measures: each start step (`data-web-boot`) with the
 * time since the activity was created, the first screen, a round trip over a
 * web message listener, and the extensions run natively (ExtensionHost).
 *
 * Results are logged under the tag `tsundoku-spike`, drawn in a panel over
 * the page, and kept in `files/spike-results.txt` across starts, with SHARE,
 * for a device no adb can reach.
 */
class LocalActivity : ComponentActivity() {
	private val tag = "tsundoku-spike"
	private val created = SystemClock.elapsedRealtime()
	private val main = Handler(Looper.getMainLooper())
	private lateinit var web: WebView
	private lateinit var results: TextView
	private val resultsFile by lazy { File(filesDir, "spike-results.txt") }
	private var lastBoot = ""
	private var bridgeMeasured = false
	private var reloadedForBuild = false

	/** The build this APK carries (build-web's `_app/version.json`). */
	private val apkBuild by lazy {
		runCatching {
			JSONObject(assets.open("web/_app/version.json").bufferedReader().readText()).getString("version")
		}.getOrDefault("")
	}
	private val network = java.util.concurrent.Executors.newFixedThreadPool(6)

	companion object {
		/** Whether this process has started the activity before: a warm start. */
		private var startedBefore = false
	}

	private fun since() = SystemClock.elapsedRealtime() - created

	/** One line of results: logged, kept in the file, and drawn in the panel. */
	private fun record(line: String) {
		Log.i(tag, line)
		resultsFile.appendText(line + "\n")
		main.post { results.text = resultsFile.readText() }
	}

	@SuppressLint("SetJavaScriptEnabled")
	override fun onCreate(savedInstanceState: Bundle?) {
		super.onCreate(savedInstanceState)
		WebView.setWebContentsDebuggingEnabled(true)

		if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
			ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(
				object : ServiceWorkerClientCompat() {
					override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? =
						LocalSite.respond(assets, request.url)
				}
			)
		}

		web = WebView(this)
		setContentView(layout())
		val runs = if (resultsFile.exists()) resultsFile.readLines().count { it.startsWith("== run") } else 0
		record(
			"== run ${runs + 1} · ${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE} · " +
				"WebView ${WebViewCompat.getCurrentWebViewPackage(this)?.versionName} · " +
				(if (startedBefore) "warm process" else "cold process")
		)
		startedBefore = true
		if (!WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST))
			record("no service worker interception on this WebView")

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
			// Numbered calls from the page (web/app-bridge.js): `fetch` for the
			// server's site requests (NativeFetch), `echo` and `ext` for the
			// spike's measurements, `result` for their answer. Anything slow
			// runs off the main thread; a reply is sent on it.
			WebViewCompat.addWebMessageListener(web, "tsundokuNative", setOf(LocalSite.ORIGIN)) {
				_, message, _, isMainFrame, reply ->
				if (!isMainFrame) return@addWebMessageListener
				val call = JSONObject(message.data ?: "{}")
				val id = call.optInt("id")
				fun answer(text: String) =
					main.post { reply.postMessage(JSONObject().put("id", id).put("answer", text).toString()) }
				when (call.optString("op")) {
					"fetch" -> network.execute { answer(NativeFetch.answer(call.optString("head"), call.optString("body"))) }
					"ext" -> network.execute { answer(ExtensionHost.popular(application)) }
					"echo" -> answer(call.optString("data"))
					"result" -> {
						recordMeasures(call.optString("data"))
						answer("")
					}
				}
			}
		} else record("no web message listener on this WebView")

		record("load at ${since()} ms")
		web.loadUrl(LocalSite.ORIGIN + "/")
		main.post(::watchBoot)
	}

	/** Records each start step as it changes, until the app is ready. */
	private fun watchBoot() {
		web.evaluateJavascript("(document.documentElement && document.documentElement.dataset.webBoot) || ''") { raw ->
			val boot = raw.trim('"')
			if (boot != lastBoot) {
				lastBoot = boot
				if (boot.isNotEmpty() && boot != "null") record("boot '$boot' at ${since()} ms")
			}
			if (boot == "ready") checkBuild() else main.postDelayed(::watchBoot, 50)
		}
	}

	/**
	 * After an APK update, the first start runs the build the service worker
	 * kept, not the one in the APK: a browser fetches a new worker only after
	 * the old one has answered the page (doc/WEB-EDITION.md, "A new build").
	 * The app knows which build it carries, so a stale one is dropped at once:
	 * the worker unregistered (the library is in OPFS, not in its caches) and
	 * the page loaded again, as a first visit.
	 */
	private fun checkBuild() {
		web.evaluateJavascript("document.documentElement.dataset.webBuild || ''") { raw ->
			val running = raw.trim('"')
			if (running == apkBuild || apkBuild.isEmpty() || reloadedForBuild) {
				record("build $running" + if (running == apkBuild) "" else " (the APK carries $apkBuild)")
				waitForApp()
				return@evaluateJavascript
			}
			reloadedForBuild = true
			record("stale build $running, the APK carries $apkBuild: dropping the service worker")
			web.evaluateJavascript(
				"navigator.serviceWorker.getRegistrations()" +
					".then((rs) => Promise.all(rs.map((r) => r.unregister())))" +
					".then(() => location.reload())",
				null
			)
			lastBoot = ""
			main.postDelayed(::watchBoot, 500)
		}
	}

	/** SvelteKit's announcer is drawn once the first screen has hydrated. */
	private fun waitForApp() {
		web.evaluateJavascript("!!document.getElementById('svelte-announcer')") { raw ->
			if (raw == "true") {
				record("first screen at ${since()} ms")
				if (!bridgeMeasured) {
					bridgeMeasured = true
					main.postDelayed(::measureBridge, 2000)
				}
			} else main.postDelayed(::waitForApp, 50)
		}
	}

	private fun measureBridge() {
		record("measuring the bridge and the extensions…")
		val script = """
			(async () => {
				const app = window.__tsundokuApp;
				if (!app) return JSON.stringify({ failed: 'no bridge' });
				const trip = (s) => app.call('echo', { data: s });
				for (let i = 0; i < 5; i++) await trip('warm');
				let t = performance.now();
				for (let i = 0; i < 100; i++) await trip('ping');
				const small = (performance.now() - t) / 100;
				// 1 MB of bytes as base64, as the engine frame carries a body.
				const big = 'QUJD'.repeat(1 << 18).slice(0, 1398104);
				t = performance.now();
				for (let i = 0; i < 10; i++) { const back = await trip(big); if (back.length !== big.length) return JSON.stringify({ failed: 'bad echo' }); }
				const large = (performance.now() - t) / 10;
				const bridge = 'bridge: small ' + small.toFixed(3) + ' ms, 1 MB ' + large.toFixed(1) + ' ms';
				t = performance.now();
				const ext = await app.call('ext');
				return JSON.stringify({ bridge, total: Math.round(performance.now() - t), ext: JSON.parse(ext) });
			})()
				.catch((e) => JSON.stringify({ failed: String(e) }))
				// Without the app bridge (a build from before it), straight to the listener.
				.then((r) => window.__tsundokuApp
					? window.__tsundokuApp.call('result', { data: r })
					: window.tsundokuNative.postMessage(JSON.stringify({ id: 0, op: 'result', data: r })));
		""".trimIndent()
		// evaluateJavascript does not wait for a promise: the page posts its
		// answer back to the listener instead.
		web.evaluateJavascript(script, null)
	}

	/** The page's answer to measureBridge, one line per extension. */
	private fun recordMeasures(json: String) {
		val o = JSONObject(json)
		if (o.has("failed")) return record("failed: ${o.getString("failed")}")
		record(o.getString("bridge"))
		val ext = o.getJSONArray("ext")
		if (ext.length() == 0) record("no extensions")
		for (i in 0 until ext.length()) {
			val e = ext.getJSONObject(i)
			val name = e.optString("pkg", e.optString("apk")).substringAfterLast('.')
			val parts = mutableListOf("load ${e.optLong("loadMs")} ms")
			if (e.has("popular")) parts += "popular ${e.getInt("popular")} in ${e.getLong("popularMs")} ms"
			if (e.has("chapters")) parts += "chapters ${e.getInt("chapters")} in ${e.getLong("chaptersMs")} ms"
			if (e.has("pages")) parts += "pages ${e.getInt("pages")} in ${e.getLong("pagesMs")} ms"
			if (e.has("error")) parts += "ERROR ${e.getString("error")}"
			if (e.has("seriesError")) parts += "ERROR ${e.getString("seriesError")}"
			record("$name: " + parts.joinToString(", "))
		}
		record("extensions, all: ${o.getLong("total")} ms")
	}

	/** The page, with the results panel over its foot. */
	private fun layout(): FrameLayout {
		val root = FrameLayout(this)
		root.addView(web, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
		results = TextView(this).apply {
			typeface = Typeface.MONOSPACE
			textSize = 10f
			setTextColor(Color.WHITE)
			setTextIsSelectable(true)
			if (resultsFile.exists()) text = resultsFile.readText()
		}
		val scroll = ScrollView(this).apply { addView(results) }
		val panel = LinearLayout(this).apply {
			orientation = LinearLayout.VERTICAL
			setBackgroundColor(Color.rgb(16, 16, 16))
			setPadding(16, 8, 16, 8)
		}
		fun button(label: String, action: () -> Unit) =
			Button(this).apply {
				text = label
				setOnClickListener { action() }
			}
		val buttons = LinearLayout(this).apply {
			orientation = LinearLayout.HORIZONTAL
			addView(button("SHARE") {
				startActivity(
					Intent.createChooser(
						Intent(Intent.ACTION_SEND)
							.setType("text/plain")
							.putExtra(Intent.EXTRA_TEXT, if (resultsFile.exists()) resultsFile.readText() else ""),
						"tsundoku spike results"
					)
				)
			})
			addView(button("HIDE") { panel.visibility = View.GONE })
			addView(button("CLEAR") {
				resultsFile.delete()
				results.text = ""
			})
		}
		panel.addView(scroll, LinearLayout.LayoutParams(MATCH_PARENT, (resources.displayMetrics.heightPixels * 0.35).toInt()))
		panel.addView(buttons)
		root.addView(panel, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT, Gravity.BOTTOM))
		// Edge to edge from Android 15: keep the panel clear of the system bars.
		ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
			val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
			view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
			insets
		}
		return root
	}

	override fun onDestroy() {
		network.shutdown()
		web.destroy()
		super.onDestroy()
	}
}
