package dev.masshiro.tsundoku.tv

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.lifecycle.Lifecycle
import androidx.webkit.CookieManagerCompat
import androidx.webkit.WebViewFeature
import eu.kanade.tachiyomi.network.NetworkHelper
import eu.kanade.tachiyomi.network.interceptor.ChallengeLog
import okhttp3.Cookie
import okhttp3.HttpUrl
import tsundoku.android.AndroidTarget
import uy.kohesive.injekt.Injekt
import uy.kohesive.injekt.api.get
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors

/**
 * A site's browser check, passed in a WebView (doc/ANDROID.md, "A site's
 * browser check"). The engine's client asks [pass] when a source's site answers
 * with one; [CheckPage] is the page, [Checks] says who waits for whom.
 */
object SiteChecks {
	/** `adb logcat -s TsundokuCheck`: each check, how it ended, what its page was refused. No cookie's value. */
	const val LOG = "TsundokuCheck"

	/** The activity a check's page can be shown over, and the page it covers. */
	class Stage(val activity: ComponentActivity, val under: WebView) {
		val inFront get() = activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
	}

	private val threads = Executors.newCachedThreadPool()
	private val checks = Checks(::now, ::someoneThere, threads::execute)

	@Volatile private var stage: Stage? = null

	fun now(): Long = SystemClock.elapsedRealtime()

	fun on(stage: Stage) {
		this.stage = stage
	}

	/** The activity is going: a page over it ends with it, at its next look. */
	fun off(activity: ComponentActivity) {
		if (stage?.activity === activity) stage = null
	}

	/** Whether a person could be asked now. */
	fun someoneThere(): Boolean = stage?.inFront == true

	fun passed(host: String) = checks.passed(host)

	fun missedSince(at: Long) = checks.missedSince(at)

	fun refused(host: String) = checks.refused(host)

	/** Whether [url]'s site lets [userAgent] in now. Waits, and never on the main thread. */
	fun pass(url: HttpUrl, userAgent: String, sentAt: Long, cancelled: () -> Boolean): Boolean =
		checks.pass(url.host, sentAt, cancelled) {
			var outcome = Checks.Outcome.FAILED
			// What BROWSE's wait reads to say the site's check is being passed.
			ChallengeLog.solving(url.host) {
				outcome = CheckPage(AndroidTarget.application, stage?.takeIf { it.inFront }, url, userAgent).run()
				Log.i(LOG, "${url.host}: ${outcome.name.lowercase()}")
				outcome.takeIf { it == Checks.Outcome.PASSED }
			}
			outcome
		}
}

/**
 * One check: its page, first out of sight, behind the app's own when the app is
 * in front; then, if it still asks for something, over it, with BACK to give
 * up. It is gone once the site lets it in, and the site's cookies are then the
 * engine's, for that site.
 */
private class CheckPage(
	private val context: Context,
	private val stage: SiteChecks.Stage?,
	private val url: HttpUrl,
	private val userAgent: String
) : CheckEvents {
	private val main = Handler(Looper.getMainLooper())
	private val done = CountDownLatch(1)

	@Volatile private var outcome = Checks.Outcome.FAILED
	private val began = SystemClock.elapsedRealtime()

	/** The status the main page last came with, 200 until an error is said; and whether it is drawn. */
	private var code = 200
	private var drawn = false

	private val jar by lazy { checkCookies() }
	private var web: WebView? = null
	private var before: String? = null
	private var shown = false

	private val back =
		object : OnBackPressedCallback(true) {
			override fun handleOnBackPressed() = end(Checks.Outcome.LEFT)
		}

	fun run(): Checks.Outcome {
		main.post {
			try {
				begin()
			} catch (e: Exception) {
				Log.w(SiteChecks.LOG, "no WebView for a check: ${e.javaClass.simpleName}")
				end(Checks.Outcome.FAILED)
			}
		}
		done.await()
		return outcome
	}

	private fun begin() {
		val servers = Servers(PrefsKeyValue(context), LocalSite.ORIGIN)
		val rules =
			CheckRules(
				servers.all().mapNotNull { android.net.Uri.parse(it.origin).host },
				SiteCheck.testSite(BuildConfig.DEBUG)
			)
		if (rules.refuses(url.toString())) return end(Checks.Outcome.FAILED)
		// The old one first, or it would be taken for what this page earns. A
		// browser that keeps it anyway is asked for another than it.
		for (line in SiteCheck.dropping(url)) jar.setCookie(url.toString(), line)
		before = SiteCheck.clearance(jar.getCookie(url.toString()))
		// An activity's, when there is one: a page's list of choices is a window over it.
		val view = checkWebView(stage?.activity ?: context, userAgent, rules, this)
		web = view
		hide(view)
		view.loadUrl(url.toString())
		look()
	}

	/** Out of sight: under the app's own page, which covers it whole, or nowhere, at a phone's size. */
	private fun hide(view: WebView) {
		val root = stage?.under?.parent as? ViewGroup
		if (root != null) {
			view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
			view.isFocusable = false
			root.addView(view, 0, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
			return
		}
		val m = context.resources.displayMetrics
		view.layout(0, 0, m.widthPixels, m.heightPixels)
	}

	private fun show(stage: SiteChecks.Stage, view: WebView) {
		shown = true
		stage.under.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
		view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
		view.isFocusable = true
		view.isFocusableInTouchMode = true
		view.bringToFront()
		view.requestFocus()
		// The activity's lifecycle holds it, as it holds the app's own, so this one
		// is still asked first after the app was put away and came back.
		stage.activity.onBackPressedDispatcher.addCallback(stage.activity, back)
		Log.i(SiteChecks.LOG, "${url.host}: shown, for a person")
	}

	/** Four times a second: has it passed, is it time to show it, or to stop. */
	private fun look() {
		val view = web ?: return
		if (stage != null && stage.activity.isDestroyed) return end(Checks.Outcome.NOBODY)
		val clearance = SiteCheck.clearance(jar.getCookie(url.toString()))
		val checked = SiteCheck.isCheckCode(code)
		// Let in: it earned a clearance, or was asked for nothing.
		if ((clearance != null && clearance != before) || (drawn && !checked)) return pass()
		val spent = SystemClock.elapsedRealtime() - began
		if (!shown && spent > UNSEEN_MS) {
			if (drawn) {
				if (stage?.inFront != true) return end(Checks.Outcome.NOBODY)
				show(stage, view)
			} else if (spent > LOAD_MS) return end(Checks.Outcome.FAILED)
		}
		if (shown && spent > PERSON_MS) return end(Checks.Outcome.LEFT)
		main.postDelayed(::look, LOOK_MS)
	}

	private fun pass() {
		val cookies = cookies()
		Injekt.get<NetworkHelper>().cookieJar.addAll(url, cookies)
		// Whose and how wide, never what.
		Log.i(SiteChecks.LOG, "${url.host}: ${cookies.joinToString { "${it.name} for ${if (it.hostOnly) "" else "."}${it.domain}${it.path}" }}")
		end(Checks.Outcome.PASSED)
	}

	private fun cookies(): List<Cookie> {
		val at = url.toString()
		return if (WebViewFeature.isFeatureSupported(WebViewFeature.GET_COOKIE_INFO))
			SiteCheck.cookies(url, CookieManagerCompat.getCookieInfo(jar, at))
		else SiteCheck.named(url, jar.getCookie(at))
	}

	override fun asking() {
		// Together, where [look] reads them: the new status with the old page drawn would be a pass.
		main.post {
			code = 200
			drawn = false
		}
	}

	override fun refused(code: Int) {
		this.code = code
	}

	override fun drawn() {
		drawn = true
	}

	override fun over() = end(Checks.Outcome.FAILED)

	/** The page goes, whichever way it ended, and the app's own is as it was. */
	private fun end(how: Checks.Outcome) {
		if (done.count == 0L) return
		outcome = how
		back.remove()
		web?.let { view ->
			web = null
			(view.parent as? ViewGroup)?.removeView(view)
			if (shown && stage != null && !stage.activity.isDestroyed) {
				stage.under.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
				stage.under.requestFocus()
			}
			// Not from inside one of its own callbacks, which is where this may be.
			main.post {
				view.stopLoading()
				view.destroy()
			}
		}
		done.countDown()
	}

	companion object {
		/** How long a check has to pass by itself, out of sight. */
		private const val UNSEEN_MS = 12_000L

		/** How long its page has to come at all. */
		private const val LOAD_MS = 30_000L

		/** How long a page waits for a person before it goes by itself. */
		private const val PERSON_MS = 5 * 60_000L

		private const val LOOK_MS = 250L
	}
}
