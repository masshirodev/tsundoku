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
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.util.concurrent.CountDownLatch

/**
 * The app's half of passing a site's browser check (doc/ANDROID.md, "A site's
 * browser check"): the activity a page can be shown over, the page itself
 * ([CheckPage]), and whether a person was missed, which a download asks. Who
 * waits for whom, and the cookies a page earns, are the engine's half
 * ([SourceChecks]), in the engine's process: this object there would know
 * nothing.
 */
object CheckDesk {
	/** `adb logcat -s TsundokuCheck`: each check, how it ended, what its page was refused. No cookie's value. */
	const val LOG = "TsundokuCheck"

	/** The activity a check's page can be shown over, and the page it covers. */
	class Stage(val activity: ComponentActivity, val under: WebView) {
		val inFront get() = activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
	}

	@Volatile private var stage: Stage? = null

	/** When a person was last wanted and not had, and whether one was there to be asked. */
	@Volatile private var missed: Pair<Long, Checks.Outcome>? = null

	/** The same clock in every process, so in the engine's too. */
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

	fun missed(how: Checks.Outcome) {
		missed = now() to how
	}

	/** How the last check that wanted a person ended without one, if that was since [at]. */
	fun missedSince(at: Long): Checks.Outcome? = missed?.takeIf { it.first >= at }?.second

	/**
	 * Opens a page for [url] under [userAgent], and waits until it has ended,
	 * which it does too when [gone] says nobody waits for it: a person would
	 * pass it for nobody. Never on the main thread.
	 */
	fun open(context: Context, url: String, userAgent: String, gone: () -> Boolean): Passage {
		val at = url.toHttpUrlOrNull() ?: return Passage(Checks.Outcome.FAILED)
		val end = CheckPage(context, stage?.takeIf { it.inFront }, at, userAgent, gone).run()
		Log.i(LOG, "${at.host}: ${end.outcome.name.lowercase()}")
		return end
	}
}

/**
 * One check: its page, first out of sight, behind the app's own when the app is
 * in front; then, if it still asks for something, over it, with BACK to give
 * up. It is gone once the site lets it in, and what the browser then holds for
 * the site is its answer.
 */
private class CheckPage(
	private val context: Context,
	private val stage: CheckDesk.Stage?,
	private val url: HttpUrl,
	private val userAgent: String,
	private val gone: () -> Boolean
) : CheckEvents {
	private val main = Handler(Looper.getMainLooper())
	private val done = CountDownLatch(1)

	@Volatile private var passage = Passage(Checks.Outcome.FAILED)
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

	fun run(): Passage {
		main.post {
			try {
				begin()
			} catch (e: Exception) {
				Log.w(CheckDesk.LOG, "no WebView for a check: ${e.javaClass.simpleName}")
				end(Checks.Outcome.FAILED)
			}
		}
		done.await()
		return passage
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

	private fun show(stage: CheckDesk.Stage, view: WebView) {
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
		Log.i(CheckDesk.LOG, "${url.host}: shown, for a person")
	}

	/** Four times a second: has it passed, is it time to show it, or to stop. */
	private fun look() {
		val view = web ?: return
		if (stage != null && stage.activity.isDestroyed) return end(Checks.Outcome.NOBODY)
		if (gone()) return end(Checks.Outcome.LEFT)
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

	/** Read for the one address this page was opened for, which [begin] asked the rules about first. */
	private fun pass() {
		val at = url.toString()
		end(
			if (WebViewFeature.isFeatureSupported(WebViewFeature.GET_COOKIE_INFO))
				Passage(Checks.Outcome.PASSED, whole = true, CookieManagerCompat.getCookieInfo(jar, at))
			else Passage(Checks.Outcome.PASSED, whole = false, listOfNotNull(jar.getCookie(at)))
		)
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

	private fun end(how: Checks.Outcome) = end(Passage(how))

	/** The page goes, whichever way it ended, and the app's own is as it was. */
	private fun end(how: Passage) {
		if (done.count == 0L) return
		passage = how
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
