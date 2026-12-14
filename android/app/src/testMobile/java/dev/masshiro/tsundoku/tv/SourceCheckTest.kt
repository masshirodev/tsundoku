package dev.masshiro.tsundoku.tv

import dev.masshiro.tsundoku.tv.Checks.Outcome
import eu.kanade.tachiyomi.network.interceptor.ChallengeLog
import okhttp3.Cookie
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * A site's check between the engine's process and the app's: what is known on
 * which side before what. The app is made up here; that the real one is
 * reached, and that its end is noticed, is the emulator's to say.
 */
class SourceCheckTest {
	private val threads = Executors.newCachedThreadPool()
	private val url = "http://a.org/list".toHttpUrl()

	/** Everything that happened, in order. */
	private val log = CopyOnWriteArrayList<String>()

	private inner class App(private val end: () -> Passage) : CheckAsk {
		@Volatile var there = false

		override fun open(url: String, userAgent: String): Passage {
			log += "open $url as $userAgent, ${ChallengeLog.json().substringAfter("solving\":").substringBefore('}')}}"
			return end()
		}

		override fun someoneThere() = there

		override fun missed(how: Outcome) {
			Thread.sleep(50)
			log += "missed $how"
		}
	}

	private var app: CheckAsk? = null

	private val check =
		SourceCheck({ 1_000 }, { app }, { of, cookies ->
			Thread.sleep(50)
			log += "kept for ${of.host}: ${cookies.joinToString { it.name }}"
		}, threads::execute)

	private fun pass(sentAt: Long = 900) = check.pass(url, "WebView/1", sentAt) { false }.also { log += if (it) "let in" else "refused" }

	@After
	fun over() {
		threads.shutdownNow()
		ChallengeLog.clear()
	}

	@Test
	fun `the cookies are kept before anybody is told, the ones who only waited too`() {
		val hold = CountDownLatch(1)
		app =
			App {
				hold.await()
				Passage(Outcome.PASSED, whole = true, listOf("cf_clearance=x; Path=/"))
			}
		val calls = (1..5).map { threads.submit<Boolean> { pass() } }
		Thread.sleep(100)
		hold.countDown()
		for (c in calls) assertTrue(c.get(5, TimeUnit.SECONDS))
		assertEquals(listOf("kept for a.org: cf_clearance") + List(5) { "let in" }, log.drop(1))
		assertTrue(log[0], log[0].startsWith("open http://a.org/list as WebView/1, {\"a.org\":"))
		assertTrue(check.passed("a.org"))
	}

	@Test
	fun `a person missed is known in the app before the call is answered, with a page and without one`() {
		app = App { Passage(Outcome.LEFT) }
		assertFalse(pass())
		assertEquals(listOf("missed LEFT", "refused"), log.drop(1))
		// The next chapter of it, within ten seconds, opens no page at all.
		log.clear()
		assertFalse(pass())
		assertEquals(listOf("missed LEFT", "refused"), log)
	}

	@Test
	fun `with no app to ask, the check fails and nothing is kept`() {
		assertFalse(pass())
		assertEquals(listOf("refused"), log)
		assertFalse(check.passed("a.org"))
	}

	@Test
	fun `an app that ended midway had nobody there, so the next one is asked at once`() {
		// What DeskThere says of a read that ended before its answer.
		app = App { Passage(Outcome.NOBODY) }
		assertFalse(pass())
		log.clear()
		app = App { Passage(Outcome.PASSED) }.apply { there = true }
		assertTrue(pass())
		assertEquals("let in", log.last())
	}

	// ---- the cookies' trip ------------------------------------------------------------------

	private fun crossed(p: Passage) = Passage.heard(p.said())

	private fun facts(c: Cookie) = listOf(c.name, c.value, c.domain, c.hostOnly, c.path, c.persistent, c.secure, c.httpOnly)

	@Test
	fun `a cookie comes out of the trip with each of its facts`() {
		val at = "https://www.a.org/x".toHttpUrl()
		val lines =
			listOf(
				"cf_clearance=a=b|c; Domain=.a.org; Path=/; Max-Age=3600; Secure; HttpOnly",
				"own=2; Path=/x; Secure",
				"plain=1"
			)
		val there = crossed(Passage(Outcome.PASSED, whole = true, lines))
		assertEquals(Outcome.PASSED, there.outcome)
		// With the rule's own list of suffixes, which a JVM test can't read.
		fun read(p: Passage) = SiteCheck.cookies(at, p.cookies) { it == "org" }.map(::facts)
		assertEquals(read(Passage(Outcome.PASSED, true, lines)), read(there))
		assertEquals(listOf("cf_clearance", "a=b|c", "a.org", false, "/", true, true, true), read(there)[0])
		assertEquals(3, read(there).size)
	}

	@Test
	fun `names and values alone stay names and values alone, for the one host`() {
		val at: HttpUrl = "https://www.a.org/x".toHttpUrl()
		val there = crossed(Passage(Outcome.PASSED, whole = false, listOf("a=1; b=2; Domain=.a.org")))
		val kept = there.cookiesFor(at)
		assertEquals(listOf("a", "b", "Domain"), kept.map { it.name })
		assertTrue(kept.all { it.hostOnly && it.domain == "www.a.org" })
		assertEquals(emptyList<Cookie>(), crossed(Passage(Outcome.PASSED)).cookiesFor(at))
	}

	@Test
	fun `no cookie of tsundoku's own goes to the engine with a site's, however the browser says them`() {
		val at = "https://www.a.org/x".toHttpUrl()
		val whole = Passage.passed(whole = true, listOf("tsundoku_paired_8790=s; Path=/; HttpOnly", "cf_clearance=x; Path=/", "not_tsundoku_=1"))
		assertEquals(listOf("cf_clearance", "not_tsundoku_"), crossed(whole).cookiesFor(at).map { it.name })
		val named = Passage.passed(whole = false, listOf("tsundoku_session=s; cf_clearance=x; tsundoku_paired=t; b=2"))
		assertEquals(listOf("cf_clearance", "b"), crossed(named).cookiesFor(at).map { it.name })
		assertEquals(emptyList<Cookie>(), Passage.passed(whole = false, listOf("tsundoku_session=s")).cookiesFor(at))
		assertEquals(emptyList<Cookie>(), Passage.passed(whole = false, emptyList()).cookiesFor(at))
	}

	@Test
	fun `every way a check ends crosses, and what is no ending is a failure`() {
		for (o in Outcome.entries) assertEquals(o, crossed(Passage(o)).outcome)
		for (said in listOf("", "passed", "ERR gone", "\nPASSED")) assertEquals(said, Outcome.FAILED, Passage.heard(said).outcome)
	}
}
