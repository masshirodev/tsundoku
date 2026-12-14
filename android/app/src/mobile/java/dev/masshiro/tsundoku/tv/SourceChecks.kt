package dev.masshiro.tsundoku.tv

import android.os.SystemClock
import android.util.Log
import eu.kanade.tachiyomi.network.NetworkHelper
import eu.kanade.tachiyomi.network.interceptor.ChallengeLog
import okhttp3.Cookie
import okhttp3.HttpUrl
import uy.kohesive.injekt.Injekt
import uy.kohesive.injekt.api.get
import java.util.concurrent.Executors

/**
 * All the engine may ask of the app about a site's browser check
 * (doc/ANDROID.md, "A site's browser check"). The page is the app's process's,
 * where the activity is, and the engine's is another: an extension runs there
 * and can call this too, so nothing here answers with more than an outcome and
 * the cookies of the site whose page was opened.
 */
interface CheckAsk {
	/** Opens a page for [url] under [userAgent], and waits until it has ended. */
	fun open(url: String, userAgent: String): Passage

	/** Whether a person could be asked now. */
	fun someoneThere(): Boolean

	/** A person was wanted and not had. Known in the app once this returns, so before the call that failed for it is answered. */
	fun missed(how: Checks.Outcome)
}

/**
 * How a check's page ended, and what the browser then held for its site:
 * [cookies] are `Set-Cookie` lines when [whole], else one line of names and
 * values, as an older WebView says them. They are read where they are kept
 * ([cookiesFor]).
 */
class Passage(val outcome: Checks.Outcome, val whole: Boolean = false, val cookies: List<String> = emptyList()) {
	fun cookiesFor(url: HttpUrl): List<Cookie> =
		if (whole) SiteCheck.cookies(url, cookies) else SiteCheck.named(url, cookies.firstOrNull())

	/** As text, a line each: no cookie can hold a line's end. */
	fun said(): String = (listOf(outcome.name, if (whole) "whole" else "named") + cookies).joinToString("\n")

	companion object {
		/** What each cookie of tsundoku's own is called by, a computer's sign-in among them (src/lib/server/pairing.ts). */
		private const val OURS = "tsundoku_"

		/**
		 * A site that let the browser in, with the cookies the browser holds for
		 * it. None of tsundoku's own: where the WebView has one jar for the whole
		 * app, a computer's sign-in can be in it under the host asked for, and what
		 * this answers goes where the extensions are.
		 */
		fun passed(whole: Boolean, cookies: List<String>): Passage {
			val own = { c: String -> c.trimStart().startsWith(OURS, ignoreCase = true) }
			return Passage(
				Checks.Outcome.PASSED,
				whole,
				if (whole) cookies.filterNot(own) else cookies.map { line -> line.split(';').filterNot(own).joinToString(";").trim() }
			)
		}

		/** [said] read back; anything else is a check that failed. */
		fun heard(said: String): Passage {
			val lines = said.split('\n')
			val outcome = Checks.Outcome.entries.firstOrNull { it.name == lines[0] } ?: return Passage(Checks.Outcome.FAILED)
			return Passage(outcome, lines.getOrNull(1) == "whole", lines.drop(2))
		}
	}
}

/**
 * The engine's half of passing a site's check: who waits for whom ([Checks]),
 * what BROWSE's wait is told ([ChallengeLog]), and the cookies, given to the
 * engine's client ([keep]) before anybody hears that the site let it in.
 * [ask] is the app's half, or null where nobody has said how to reach it.
 */
class SourceCheck(
	private val now: () -> Long,
	private val ask: () -> CheckAsk?,
	private val keep: (HttpUrl, List<Cookie>) -> Unit,
	run: (Runnable) -> Unit
) {
	private val checks = Checks(now, { ask()?.someoneThere() == true }, run) { ask()?.missed(it) }

	fun now() = now.invoke()

	fun passed(host: String) = checks.passed(host)

	fun refused(host: String) = checks.refused(host)

	/** Whether [url]'s site lets [userAgent] in now. Waits, and never on the main thread. */
	fun pass(url: HttpUrl, userAgent: String, sentAt: Long, cancelled: () -> Boolean): Boolean =
		checks.pass(url.host, sentAt, cancelled) {
			var outcome = Checks.Outcome.FAILED
			// What BROWSE's wait reads to say the site's check is being passed.
			ChallengeLog.solving(url.host) {
				val end = ask()?.open(url.toString(), userAgent) ?: Passage(Checks.Outcome.FAILED)
				if (end.outcome == Checks.Outcome.PASSED) keep(url, end.cookiesFor(url))
				outcome = end.outcome
				outcome.takeIf { it == Checks.Outcome.PASSED }
			}
			outcome
		}
}

/**
 * [SourceCheck] for the engine's client, in the process the engine runs in and
 * no other: it ends with the cookies it speaks for. The app's process asks
 * [CheckDesk], which is its half.
 */
object SourceChecks {
	/** The app's half. Said again with each call the app makes, so an app that started anew is the one that is asked. */
	@Volatile var ask: CheckAsk? = null

	private val threads = Executors.newCachedThreadPool()
	private val one =
		SourceCheck(SystemClock::elapsedRealtime, ::ask, { url, cookies ->
			Injekt.get<NetworkHelper>().cookieJar.addAll(url, cookies)
			// Whose and how wide, never what.
			Log.i(CheckDesk.LOG, "${url.host}: ${cookies.joinToString { "${it.name} for ${if (it.hostOnly) "" else "."}${it.domain}${it.path}" }}")
		}, threads::execute)

	fun now() = one.now()

	fun passed(host: String) = one.passed(host)

	fun refused(host: String) = one.refused(host)

	fun pass(url: HttpUrl, userAgent: String, sentAt: Long, cancelled: () -> Boolean) = one.pass(url, userAgent, sentAt, cancelled)
}
