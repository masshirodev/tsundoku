package dev.masshiro.tsundoku.tv

import fi.iki.elonen.NanoHTTPD
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress

/**
 * What a novel plugin's request may reach on THIS PHONE: the ranges of
 * src/lib/server/public-ip.ts at every edge, and each hop of a redirect,
 * through the OkHttp client the app uses. Phone flavour only: the TV app has
 * neither.
 */
class PublicAddressTest {
	private fun public(ip: String) = PublicAddress.isPublic(InetAddress.getByName(ip))

	/** Each range that is not global, its first and last address, and the one on either side where that is public. */
	@Test
	fun `every IPv4 range is refused from its first address to its last`() {
		val ranges = listOf(
			listOf(null, "0.0.0.0", "0.255.255.255", "1.0.0.0"),
			listOf("9.255.255.255", "10.0.0.0", "10.255.255.255", "11.0.0.0"),
			listOf("100.63.255.255", "100.64.0.0", "100.127.255.255", "100.128.0.0"),
			listOf("126.255.255.255", "127.0.0.0", "127.255.255.255", "128.0.0.0"),
			listOf("169.253.255.255", "169.254.0.0", "169.254.255.255", "169.255.0.0"),
			listOf("172.15.255.255", "172.16.0.0", "172.31.255.255", "172.32.0.0"),
			listOf("191.255.255.255", "192.0.0.0", "192.0.0.255", "192.0.1.0"),
			listOf("192.0.1.255", "192.0.2.0", "192.0.2.255", "192.0.3.0"),
			listOf("192.88.98.255", "192.88.99.0", "192.88.99.255", "192.88.100.0"),
			listOf("192.167.255.255", "192.168.0.0", "192.168.255.255", "192.169.0.0"),
			listOf("198.17.255.255", "198.18.0.0", "198.19.255.255", "198.20.0.0"),
			listOf("198.51.99.255", "198.51.100.0", "198.51.100.255", "198.51.101.0"),
			listOf("203.0.112.255", "203.0.113.0", "203.0.113.255", "203.0.114.0"),
			listOf("223.255.255.255", "224.0.0.0", "239.255.255.255", null),
			listOf(null, "240.0.0.0", "255.255.255.255", null)
		)
		for ((before, first, last, after) in ranges) {
			assertFalse(first, public(first!!))
			assertFalse(last, public(last!!))
			before?.let { assertTrue(it, public(it)) }
			after?.let { assertTrue(it, public(it)) }
		}
	}

	@Test
	fun `IPv6 is public inside global unicast only, less its reserved parts`() {
		for (ip in listOf(
			"::", "::1", "::7f00:1", "fe80::1", "fc00::1", "fd7a:115c:a1e0::1", "ff02::1", "1fff:ffff::1", "4000::1",
			"2001::1", "2001:1ff:ffff::1", "2001:db8::1", "2001:db8:ffff::1", "3fff::1", "3fff:fff:ffff::1"
		)) assertFalse(ip, public(ip))
		for (ip in listOf("2000::1", "2001:200::1", "2001:db7::1", "2001:db9::1", "2606:4700::1111", "3ffe::1", "3fff:1000::1"))
			assertTrue(ip, public(ip))
	}

	@Test
	fun `an IPv6 address carrying an IPv4 one is judged by it`() {
		for (inside in listOf("127.0.0.1" to false, "192.168.1.1" to false, "100.64.0.1" to false, "1.1.1.1" to true)) {
			val (v4, expected) = inside
			val hex = v4.split('.').map { it.toInt() }.let { (a, b, c, d) -> "%x:%x".format(a * 256 + b, c * 256 + d) }
			for (ip in listOf("::ffff:$v4", "64:ff9b::$hex", "2002:$hex::1")) assertEquals(ip, expected, public(ip))
		}
	}

	@Test
	fun `a name that can only be local is one, however it is written`() {
		for (name in listOf("localhost", "LOCALHOST", "nas.local", "router", "router.", "nas.lan.", "a.internal", "x.home.arpa"))
			assertTrue(name, PublicAddress.isLocalName(name))
		for (name in listOf("novels.example", "lan.example", "notlocal.example.", "mylan.com"))
			assertFalse(name, PublicAddress.isLocalName(name))
	}

	private fun refused(run: () -> Unit) = assertThrows(NotPublicException::class.java) { run() }.message

	@Test
	fun `a name with one public and one private address is refused whole`() {
		val both = listOf(InetAddress.getByName("1.1.1.1"), InetAddress.getByName("192.168.1.1"))
		assertEquals(
			"refused: rebind.example is not on the internet",
			refused { PublicAddress.resolve("rebind.example") { both } }
		)
		refused { PublicAddress.resolve("nobody.example") { emptyList() } }
		assertEquals(both.take(1), PublicAddress.resolve("novels.example") { both.take(1) })
	}

	/** Follows a chain of made-up answers; what was sent, in order. */
	private fun walk(first: String, answers: Map<String, String>): Pair<List<String>, String?> {
		val sent = mutableListOf<String>()
		val why = runCatching {
			PublicAddress.follow(
				first,
				address = { it.substringBefore("://") to it.substringAfter("://").substringBefore('/') },
				send = { sent += it; it },
				redirect = { at, _ -> answers[at] }
			)
		}.exceptionOrNull()
		return sent to why?.message
	}

	@Test
	fun `a redirect to the reader's own network is never sent`() {
		for (end in listOf("http://192.168.1.1/", "http://127.0.0.1/", "http://nas.lan/", "file://x/etc")) {
			val (sent, why) = walk("https://a.example/", mapOf("https://a.example/" to "https://b.example/", "https://b.example/" to end))
			assertEquals(listOf("https://a.example/", "https://b.example/"), sent)
			assertTrue(why, why!!.startsWith("refused: "))
		}
		assertEquals(listOf("https://a.example/") to null, walk("https://a.example/", emptyMap()))
	}

	@Test
	fun `a redirect that goes round is given up`() {
		val (sent, why) = walk("https://a.example/", mapOf("https://a.example/" to "https://a.example/"))
		assertEquals(6, sent.size)
		assertEquals("refused: too many redirects", why)
	}

	// ---- the client itself ---------------------------------------------------

	/** A loopback server, and how many requests it had. */
	private fun serving(run: (base: String, hits: List<String>) -> Unit) {
		val hits = mutableListOf<String>()
		val server = object : NanoHTTPD("127.0.0.1", 0) {
			override fun serve(session: IHTTPSession): Response {
				hits += "${session.method} ${session.uri}"
				return newFixedLengthResponse("ok")
			}
		}
		server.start()
		try {
			run("127.0.0.1:${server.listeningPort}", hits)
		} finally {
			server.stop()
		}
	}

	@Test
	fun `the client refuses a loopback address, and a name that leads to one, with nothing sent`() = serving { at, hits ->
		val asked = mutableListOf<String>()
		val client = NativeFetch.publicClient { asked += it; listOf(InetAddress.getByName("127.0.0.1")) }
		val port = at.substringAfter(':')
		fun send(url: String) = NativeFetch.sendPublic(Request.Builder().url(url).build(), client).close()

		assertEquals("refused: 127.0.0.1 is not on the internet", refused { send("http://$at/") })
		assertEquals(emptyList<String>(), asked)
		assertEquals("refused: rebind.example is not on the internet", refused { send("http://rebind.example:$port/") })
		// Both are 127.0.0.1 to OkHttp, which never asks its Dns about either.
		refused { send("http://127.1:$port/") }
		refused { send("http://2130706433:$port/") }
		// In hexadecimal it is a name to OkHttp, so the lookup sees it.
		refused { send("http://0x7f.1:$port/") }
		assertEquals(listOf("rebind.example", "0x7f.1"), asked)
		assertEquals(emptyList<String>(), hits)
	}

	@Test
	fun `OkHttp never asks its Dns about a host written as an address`() = serving { at, hits ->
		// Why the literal check exists: this client's lookup would refuse everything.
		val client = NativeFetch.publicClient { throw AssertionError("asked about $it") }
		for (host in listOf("127.0.0.1", "127.1", "2130706433"))
			client.newCall(Request.Builder().url("http://$host:${at.substringAfter(':')}/$host").build()).execute().close()
		assertEquals(listOf("GET /127.0.0.1", "GET /127.1", "GET /2130706433"), hits)
	}

	@Test
	fun `an unmarked request reaches the reader's own network as before`() = serving { at, hits ->
		// android.util.Base64 answers null here, so only the request is read.
		NativeFetch.answer("GET\nhttp://$at/unmarked\nAccept: */*\n", "")
		NativeFetch.answer("GET\nhttp://$at/marked\nX-Tsundoku-Public: 1\n", "").let {
			assertEquals("ERR refused: 127.0.0.1 is not on the internet", it)
		}
		NativeFetch.answer("GET\nhttp://$at/marked\nx-tsundoku-PUBLIC : 1\n", "").let {
			assertTrue(it, it.startsWith("ERR refused: "))
		}
		assertEquals(listOf("GET /unmarked"), hits)
	}

	/** A client whose every answer is made here, by address: what it was asked, as it would go out. */
	private fun answering(sent: MutableList<Request>, location: (String) -> Pair<Int, String>?) =
		OkHttpClient.Builder().followRedirects(false).addInterceptor { chain ->
			val request = chain.request().also { sent += it }
			val to = location(request.url.toString())
			okhttp3.Response.Builder().request(request).protocol(okhttp3.Protocol.HTTP_1_1).message("")
				.code(to?.first ?: 200).apply { to?.let { header("Location", it.second) } }
				.body(okhttp3.ResponseBody.EMPTY).build()
		}.build()

	@Test
	fun `a redirect is followed as a browser follows it`() {
		val sent = mutableListOf<Request>()
		val client = answering(sent) {
			when (it) {
				"https://a.example/post" -> 302 to "/next"
				"https://a.example/next" -> 307 to "https://b.example/last"
				else -> null
			}
		}
		val first = Request.Builder().url("https://a.example/post").post("q".toRequestBody())
			.header("Authorization", "x").header("Cookie", "a=1").header("Referer", "https://a.example/").build()
		val end = NativeFetch.sendPublic(first, client)
		assertEquals("https://b.example/last", end.request.url.toString())
		assertEquals(listOf("POST", "GET", "GET"), sent.map { it.method })
		assertEquals(listOf("a=1", "a=1", null), sent.map { it.header("Cookie") })
		assertEquals(null, sent.last().header("Authorization"))
		assertEquals("https://a.example/", sent.last().header("Referer"))
	}

	@Test
	fun `a redirect off the internet stops the client's chain`() {
		val sent = mutableListOf<Request>()
		val client = answering(sent) { if (it == "https://a.example/") 301 to "http://192.168.1.1/admin" else null }
		assertEquals(
			"refused: 192.168.1.1 is not on the internet",
			refused { NativeFetch.sendPublic(Request.Builder().url("https://a.example/").build(), client) }
		)
		assertEquals(1, sent.size)
	}
}
