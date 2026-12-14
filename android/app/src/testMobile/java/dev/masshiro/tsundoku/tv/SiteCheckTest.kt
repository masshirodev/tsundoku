package dev.masshiro.tsundoku.tv

import dev.masshiro.tsundoku.tv.Checks.Outcome
import okhttp3.Cookie
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.net.UnknownHostException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** A site's browser check (SiteCheck.kt): every rule of it but the WebView. */
class SiteCheckTest {
	private val site = "https://read.example.org/list".toHttpUrl()

	/** OkHttp's list of them is one of Android's assets: the emulator runs the real one. */
	private fun of(url: okhttp3.HttpUrl, line: String) = SiteCheck.cookies(url, listOf(line)) { it in setOf("org", "co.uk") }

	private fun sentTo(c: Cookie, url: String) = c.matches(url.toHttpUrl())

	@Test
	fun `a check is a 403 or 503 from the one company that asks them`() {
		assertTrue(SiteCheck.isCheck(403, "cloudflare"))
		assertTrue(SiteCheck.isCheck(503, "cloudflare-nginx"))
		assertFalse(SiteCheck.isCheck(403, "nginx"))
		assertFalse(SiteCheck.isCheck(403, null))
		assertFalse(SiteCheck.isCheck(200, "cloudflare"))
		assertFalse(SiteCheck.isCheck(429, "cloudflare"))
	}

	@Test
	fun `a host's own cookie is sent to that host alone`() {
		for (line in listOf(
			"cf_clearance=a; path=/; secure; httponly",
			"cf_clearance=a; domain=read.example.org; path=/; secure; httponly"
		)) {
			val c = of(site, line).single()
			assertTrue(line, c.hostOnly && c.secure && c.httpOnly)
			assertTrue(sentTo(c, "https://read.example.org/s/1"))
			assertFalse("a sibling", sentTo(c, "https://img.example.org/"))
			assertFalse("under it", sentTo(c, "https://a.read.example.org/"))
			assertFalse("over it", sentTo(c, "https://example.org/"))
			assertFalse("not over TLS", sentTo(c, "http://read.example.org/"))
		}
	}

	@Test
	fun `a site's cookie is sent under the domain it names, and to no lookalike`() {
		val c = of(site, "cf_clearance=a; domain=.example.org; path=/; secure").single()
		assertFalse(c.hostOnly)
		assertTrue(sentTo(c, "https://read.example.org/"))
		assertTrue(sentTo(c, "https://img.example.org/"))
		assertFalse(sentTo(c, "https://notexample.org/"))
		assertFalse(sentTo(c, "https://example.org.evil.net/"))
	}

	@Test
	fun `a domain that isn't the site's, or is everybody's, is not believed`() {
		for (domain in listOf(".other.org", ".notexample.org", ".org", ".img.example.org")) {
			val c = of(site, "cf_clearance=a; domain=$domain; path=/").single()
			assertTrue(domain, c.hostOnly)
			assertEquals("read.example.org", c.domain)
		}
		// A name that only ends like the one it claims.
		val like = of("https://notexample.org/".toHttpUrl(), "cf_clearance=a; domain=.example.org; path=/").single()
		assertEquals("notexample.org", like.domain)
		assertFalse(sentTo(like, "https://example.org/"))
		// A public suffix of two labels, whose every child is somebody else's.
		val shared = of("https://mine.co.uk/".toHttpUrl(), "a=b; domain=.co.uk").single()
		assertTrue(shared.hostOnly)
		assertEquals("mine.co.uk", shared.domain)
	}

	@Test
	fun `path and expiry are kept`() {
		val c = of(site, "a=b; domain=.example.org; path=/read; expires=Wed, 01 Jan 2098 00:00:00 GMT").single()
		assertEquals("/read", c.path)
		assertTrue(c.persistent)
		assertEquals(4039372800000L, c.expiresAt)
		assertFalse(sentTo(c, "https://read.example.org/list"))
		assertTrue(of(site, "nonsense").isEmpty())
	}

	@Test
	fun `names and values alone are the one host's`() {
		val all = SiteCheck.named(site, "cf_clearance=a=b; __cf_bm=c")
		assertEquals(listOf("cf_clearance" to "a=b", "__cf_bm" to "c"), all.map { it.name to it.value })
		for (c in all) {
			assertTrue(c.hostOnly && c.secure)
			assertFalse(sentTo(c, "https://img.example.org/"))
		}
		assertTrue(SiteCheck.named(site, null).isEmpty())
		assertFalse(SiteCheck.named("http://read.example.org/".toHttpUrl(), "a=b").single().secure)
	}

	@Test
	fun `the old clearance is dropped for the host and all over it`() {
		assertEquals(
			listOf("", "; Domain=read.example.org", "; Domain=example.org"),
			SiteCheck.dropping(site).map { it.removePrefix("cf_clearance=; Path=/; Max-Age=0; Secure") }
		)
		assertEquals("a", SiteCheck.clearance("x=y; cf_clearance=a"))
		assertNull(SiteCheck.clearance("x=y; not_cf_clearance=a"))
		assertNull(SiteCheck.clearance("cf_clearance="))
		assertNull(SiteCheck.clearance(null))
	}

	// ---- where its page may go -------------------------------------------------------------

	private val names = mapOf("example.org" to "93.184.215.14", "home.example.org" to "192.168.1.4", "box.tail.ts.net" to "100.100.1.1")
	private var asked = 0
	private val rules =
		CheckRules(listOf("Reader.example.com", "box.tail.ts.net")) { name ->
			asked++
			listOf(InetAddress.getByName(names[name] ?: throw UnknownHostException(name)))
		}

	@Test
	fun `a check's page reaches the internet and nothing of the app's`() {
		assertFalse(rules.refuses("https://example.org/cdn-cgi/challenge"))
		for (url in listOf(
			"https://reader.example.com/", "http://READER.example.com:8080/pair/tv", "http://box.tail.ts.net/",
			"https://local.tsundoku.invalid/", "http://engine.tsundoku.invalid/image/a",
			"https://appassets.androidplatform.net/pair/index.html",
			"http://127.0.0.1/", "http://2130706433/", "http://[::1]/", "http://10.0.2.2:8791/", "http://192.168.1.4/",
			"http://100.100.1.1/", "http://localhost/", "http://nas.local/", "http://nas/",
			"file:///data/data/x", "content://x/y", "javascript:1", "intent://x#Intent;end", "ws://example.org/"
		)) {
			assertTrue(url, rules.refuses(url))
			assertTrue(url, rules.refusesRequest(url))
		}
		assertEquals("nothing of those was looked up", 0, asked)
	}

	@Test
	fun `a request is refused by what its name leads to, asked once`() {
		assertFalse(rules.refuses("https://home.example.org/"))
		repeat(3) { assertTrue(rules.refusesRequest("https://home.example.org/$it")) }
		assertFalse(rules.refusesRequest("https://example.org/a.js"))
		assertEquals(2, asked)
		// Nobody's name: the WebView says so itself.
		assertFalse(rules.refusesRequest("https://gone.example.org/"))
		assertFalse(rules.refusesRequest("data:image/png;base64,AA"))
		assertFalse(rules.refusesRequest("blob:https://example.org/1"))
	}

	@Test
	fun `the emulator's site is a debug build's to open, and the release has none`() {
		val made = "http://127.0.0.1:8791/checked/list"
		assertEquals("", SiteCheck.testSite(debug = false))
		assertTrue(CheckRules(emptyList(), SiteCheck.testSite(debug = false)).refuses(made))
		val debug = CheckRules(emptyList(), SiteCheck.testSite(debug = true))
		assertFalse(debug.refuses(made))
		assertFalse(debug.refusesRequest(made))
		assertTrue(debug.refuses("http://127.0.0.1:8792/"))
		assertTrue(debug.refuses("http://10.0.2.2:8791/"))
		// This very build's, whichever it is.
		assertEquals(if (BuildConfig.DEBUG) "127.0.0.1:8791" else "", SiteCheck.testSite(BuildConfig.DEBUG))
	}

	@Test
	fun `a service worker is registered by this app's pages and the computers' alone`() {
		val script = mapOf("Service-Worker" to "script")
		assertTrue(CheckRules.refusesWorker("https://example.org/sw.js", script, listOf("reader.example.com")))
		assertFalse(CheckRules.refusesWorker("https://reader.example.com/service-worker.js", script, listOf("reader.example.com")))
		assertFalse(CheckRules.refusesWorker("https://example.org/a.png", emptyMap(), listOf("reader.example.com")))
	}

	// ---- one a host --------------------------------------------------------------------------

	private var clock = 1_000L
	private val threads = Executors.newCachedThreadPool()
	private var there = false
	private val missed = mutableListOf<Outcome>()
	private val checks = Checks({ clock }, { there }, threads::execute) { missed += it }

	@Test
	fun `calls that meet a check together wait for one solve`() {
		var solves = 0
		val hold = CountDownLatch(1)
		val solve = {
			solves++
			hold.await()
			Outcome.PASSED
		}
		val calls = (1..5).map { threads.submit<Boolean> { checks.pass("a.org", 900, { false }, solve) } }
		// Another site's is nobody's to wait for.
		assertFalse(checks.pass("b.org", 900, { false }) { Outcome.FAILED })
		hold.countDown()
		for (c in calls) assertTrue(c.get(5, TimeUnit.SECONDS))
		assertEquals(1, solves)
		assertTrue(checks.passed("a.org"))
		assertFalse(checks.passed("b.org"))
	}

	@Test
	fun `one sent before the site let the app in goes again with no solve of its own, one sent after is checked again`() {
		assertTrue(checks.pass("a.org", 900, { false }) { Outcome.PASSED })
		assertTrue(checks.pass("a.org", 950, { false }) { error("solved twice") })
		var again = false
		clock = 60_000
		checks.pass("a.org", 59_000, { false }) {
			again = true
			Outcome.PASSED
		}
		assertTrue(again)
	}

	@Test
	fun `a call that runs out leaves the page to go on, and the next finds it passed`() {
		val hold = CountDownLatch(1)
		val passed = CountDownLatch(1)
		assertFalse(
			checks.pass("a.org", 900, { true }) {
				hold.await()
				Outcome.PASSED.also { passed.countDown() }
			}
		)
		val next = threads.submit<Boolean> { checks.pass("a.org", 950, { false }) { error("a second page") } }
		hold.countDown()
		assertTrue(next.get(5, TimeUnit.SECONDS))
	}

	@Test
	fun `somebody who left is not asked again by the rest of the same page`() {
		assertFalse(checks.pass("a.org", 900, { false }) { Outcome.LEFT })
		assertEquals(listOf(Outcome.LEFT), missed)
		clock += 5_000
		assertFalse(checks.pass("a.org", 5_900, { false }) { error("asked again") })
		assertEquals("and that one was missed too", listOf(Outcome.LEFT, Outcome.LEFT), missed)
		clock += Checks.QUIET_MS
		assertTrue(checks.pass("a.org", clock, { false }) { Outcome.PASSED })
	}

	@Test
	fun `with nobody there it is asked again as soon as somebody is`() {
		assertFalse(checks.pass("a.org", 900, { false }) { Outcome.NOBODY })
		assertEquals(listOf(Outcome.NOBODY), missed)
		// A download asks for a page twice: the second has nobody either, and no page of its own.
		clock += 1_000
		assertFalse(checks.pass("a.org", 1_900, { false }) { error("asked again") })
		assertEquals(listOf(Outcome.NOBODY, Outcome.NOBODY), missed)
		there = true
		assertTrue(checks.pass("a.org", 2_000, { false }) { Outcome.PASSED })
	}

	@Test
	fun `a check after a pass is the site's answer, and a solve that breaks is a no`() {
		assertTrue(checks.pass("a.org", 900, { false }) { Outcome.PASSED })
		checks.refused("a.org")
		assertFalse(checks.pass("a.org", 1_000, { false }) { error("asked again") })
		assertFalse(checks.pass("b.org", 900, { false }) { error("no WebView") })
		assertEquals("neither wanted a person", emptyList<Outcome>(), missed)
	}

	// ---- the name it all goes by ------------------------------------------------------------

	@Test
	fun `the engine is told no User-Agent, so its sources go out by the WebView's`() {
		assertEquals(
			"POST\nhttp://engine.tsundoku.invalid/dalvik\ncontent-type: application/json\nx-a: user-agent: b\n",
			LocalEngine.withoutUserAgent(
				"POST\nhttp://engine.tsundoku.invalid/dalvik\ncontent-type: application/json\nUser-Agent: Desktop/1\nx-a: user-agent: b\n"
			)
		)
		assertEquals("GET\n/capabilities", LocalEngine.withoutUserAgent("GET\n/capabilities"))
	}
}
