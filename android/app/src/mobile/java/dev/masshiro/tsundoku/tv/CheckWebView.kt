package dev.masshiro.tsundoku.tv

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.util.Log
import android.view.View
import android.webkit.CookieManager
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.RenderProcessGoneDetail
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream

/** What a check's page tells whoever opened it; [asking] on a thread of the WebView's, the rest on the main one. */
interface CheckEvents {
	/** Its main page is being asked for. */
	fun asking()

	/** Its main page came with an error's status. */
	fun refused(code: Int)

	/** A page is drawn. */
	fun drawn()

	/** No page came, or it went where it may not, or Android ended the WebView. */
	fun over()
}

/** The browser profile a check's page has to itself, where the WebView can give it one. */
private const val PROFILE = "site-checks"

private fun ownProfile() = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

/** The cookies [checkWebView]'s pages are given and leave. */
fun checkCookies(): CookieManager =
	if (ownProfile()) ProfileStore.getInstance().getOrCreateProfile(PROFILE).cookieManager else CookieManager.getInstance()

/**
 * The one place a WebView for a site's browser check is made (doc/ANDROID.md,
 * "A site's browser check"). The page in it is a stranger's: it gets no object
 * of the app's, by a listener or an interface, whatever happens here later
 * (CheckWebViewTest reads this file for one); no files, no windows, no
 * permissions, no downloads, no dialogs; and it goes where [rules] lets it.
 *
 * Its cookies are a profile's of its own. Where the WebView is too old for one
 * it shares the app's, which holds the computers' sign-ins, and then [rules]
 * alone keep the page from them: refused where it navigates, where a redirect
 * takes it, and in every request a page or a frame of it makes.
 */
@SuppressLint("SetJavaScriptEnabled")
fun checkWebView(context: Context, userAgent: String, rules: CheckRules, told: CheckEvents): WebView {
	val web = WebView(context)
	if (ownProfile()) {
		// Before anything else is asked of the view: a profile can't be changed after.
		WebViewCompat.setProfile(web, PROFILE)
		workers(ProfileStore.getInstance().getOrCreateProfile(PROFILE).serviceWorkerController, rules)
	} else Log.w(SiteChecks.LOG, "this WebView has no profiles: a check's page shares the app's, behind its rules")
	web.settings.apply {
		javaScriptEnabled = true
		domStorageEnabled = true
		if (userAgent.isNotEmpty()) userAgentString = userAgent
		allowFileAccess = false
		allowContentAccess = false
		setGeolocationEnabled(false)
		// Asked for, so it can be refused: without it a new window's page takes this one's place.
		setSupportMultipleWindows(true)
		javaScriptCanOpenWindowsAutomatically = false
		builtInZoomControls = true
		displayZoomControls = false
	}
	checkCookies().setAcceptThirdPartyCookies(web, false)
	web.overScrollMode = View.OVER_SCROLL_NEVER
	web.webViewClient = CheckClient(rules, told)
	web.webChromeClient = NoDialogs
	return web
}

private fun workers(of: ServiceWorkerController, rules: CheckRules) {
	of.serviceWorkerWebSettings.apply {
		allowContentAccess = false
		allowFileAccess = false
	}
	of.setServiceWorkerClient(
		object : ServiceWorkerClient() {
			override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? =
				if (rules.refusesRequest(request.url.toString())) refusal() else null
		}
	)
}

/** The answer to a request that may not be made. */
fun refusal() = WebResourceResponse("text/plain", "utf-8", 403, "Refused", emptyMap(), ByteArrayInputStream(ByteArray(0)))

private class CheckClient(private val rules: CheckRules, private val told: CheckEvents) : WebViewClient() {
	override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
		if (rules.refusesRequest(request.url.toString())) {
			Log.w(SiteChecks.LOG, "a check's page was refused ${request.url.scheme}://${request.url.host}")
			return refusal()
		}
		if (request.isForMainFrame) told.asking()
		return null
	}

	/** A link, a script's navigation or a redirect, in the page or a frame of it: not a POST, which [onPageStarted] sees. */
	override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
		request.url.scheme != "about" && rules.refuses(request.url.toString())

	override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
		if (url.startsWith("about:") || !rules.refuses(url)) return
		view.stopLoading()
		told.over()
	}

	override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
		if (request.isForMainFrame) told.refused(response.statusCode)
	}

	override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
		if (request.isForMainFrame) told.over()
	}

	override fun onPageFinished(view: WebView, url: String) = told.drawn()

	/** Unanswered, Android ends the app with it. */
	override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
		told.over()
		return true
	}
}

/** No alert, no question before leaving: a page behind the app's own can't put one over it. Permissions, files and new windows are refused by the class as it is. */
private object NoDialogs : WebChromeClient() {
	private fun no(result: JsResult): Boolean {
		result.cancel()
		return true
	}

	override fun onJsAlert(view: WebView, url: String, message: String?, result: JsResult) = no(result)

	override fun onJsConfirm(view: WebView, url: String, message: String?, result: JsResult) = no(result)

	override fun onJsPrompt(view: WebView, url: String, message: String?, defaultValue: String?, result: JsPromptResult) = no(result)

	override fun onJsBeforeUnload(view: WebView, url: String, message: String?, result: JsResult): Boolean {
		result.confirm()
		return true
	}
}
