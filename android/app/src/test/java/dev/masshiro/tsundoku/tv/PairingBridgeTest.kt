package dev.masshiro.tsundoku.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.TimeUnit

/**
 * Every bridge call that writes, probes or opens a screen that writes, asked
 * from an unknown page, from the app's own and from a known server's.
 * The Host stands in for the activity and records what the bridge asked of it.
 */
class PairingBridgeTest {
	private class Map : Servers.KeyValue {
		val m = mutableMapOf<String, String>()

		override fun get(key: String) = m[key]

		override fun put(key: String, value: String) {
			m[key] = value
		}

		override fun remove(key: String) {
			m.remove(key)
		}
	}

	private class FakeHost(var top: String?) : PairingBridge.Host {
		val calls = mutableListOf<String>()

		override fun topUrl() = top

		override fun onUi(block: () -> Unit) = block()

		override fun serversChanged() {
			calls += "serversChanged"
		}

		override fun clearCookies(origin: String) {
			calls += "clearCookies $origin"
		}

		override fun openServer(origin: String) {
			calls += "openServer $origin"
		}

		override fun showAsset(hash: String) {
			calls += "showAsset $hash"
		}

		override fun postProbe(origin: String, ok: Boolean) {
			calls += "postProbe $origin"
		}

		/** The updater's asks, in order; its state is a fixed offer. */
		val updates =
			object : PairingBridge.AppUpdates {
				override fun stateJson() = STATE

				override fun check() {
					calls += "appCheck"
				}

				override fun download() {
					calls += "appDownload"
				}

				override fun install() {
					calls += "appInstall"
				}
			}

		override fun updater(): PairingBridge.AppUpdates = updates

		val keeping = FakeKeeper(calls)

		override fun keeper(): Keeper = keeping

		override fun askNotifications() {
			calls += "askNotifications"
		}

		companion object {
			const val STATE = """{"running":"2026.11.05","phase":"available","checkedAt":1}"""
		}
	}

	/** Keeps the probes it is handed instead of running them: no network in a unit test. */
	private class Held : AbstractExecutorService() {
		val tasks = mutableListOf<Runnable>()

		override fun execute(command: Runnable) {
			tasks += command
		}

		override fun shutdown() {}

		override fun shutdownNow(): MutableList<Runnable> = mutableListOf()

		override fun isShutdown() = false

		override fun isTerminated() = false

		override fun awaitTermination(timeout: Long, unit: TimeUnit) = true
	}

	private val home = "http://192.168.1.23:42143"
	private val zen = "https://zen.tailnet.ts.net:8443"
	private val asset = BridgeGuard.ASSET + "#lost=x"

	private class World(top: String?) {
		val kv = Map()
		val servers = Servers(kv, LOCAL) { 1_000L }
		val host = FakeHost(top)
		val io = Held()

		/** A TV on its home Wi-Fi, so every read has something real to refuse. */
		val bridge = PairingBridge(host, servers, io, interfaces = { listOf("wlan0" to "192.168.1.40") })

		/** The store and every call the host saw: what a refused call must leave as it was. */
		fun snapshot() = Triple(kv.m.toMap(), host.calls.toList(), io.tasks.size)
	}

	private fun world(top: String?): World {
		val w = World(top)
		w.servers.add("http://192.168.1.23:42143")
		w.servers.add("https://zen.tailnet.ts.net:8443")
		w.servers.named("http://192.168.1.23:42143", "HOME")
		w.host.calls.clear()
		return w
	}

	/** Each guarded call, by name, as a page would make it. */
	private val guarded: List<Pair<String, (PairingBridge) -> Unit>> =
		listOf(
			"remember" to { b -> b.remember("http://192.168.1.99:42143") },
			"forget" to { b -> b.forget() },
			"forgetServer" to { b -> b.forgetServer(home) },
			"move" to { b -> b.move(home, "http://192.168.1.99:42143") },
			"rename" to { b -> b.rename(home, "Living room") },
			"named" to { b -> b.named(home, "EVIL") },
			"holds" to { b -> b.holds(LOCAL, "3", "4096") },
			"probe" to { b -> b.probe("http://192.168.1.1:80") },
			"addServer" to { b -> b.addServer() },
			"renameServer" to { b -> b.renameServer(home) },
			"keep" to { b -> b.keep(home, "3", "[1,2]") },
			"unkeep" to { b -> b.unkeep(home, "3", "all") },
			"keepControl" to { b -> b.keepControl("pause", "", "") },
			"keepSet" to { b -> b.keepSet("limit", "0") },
			"keepSweep" to { b -> b.keepSweep("", "") }
		)

	@Test
	fun `an unknown page changes nothing through any guarded call`() {
		val unknown =
			listOf(
				"https://example.com/",
				"http://192.168.1.23:42144/",
				"https://192.168.1.23:42143/",
				"about:blank",
				null
			)
		for (top in unknown) {
			for ((name, call) in guarded) {
				val w = world(top)
				val before = w.snapshot()
				call(w.bridge)
				assertEquals("$name from $top", before, w.snapshot())
			}
		}
	}

	@Test
	fun `forgetServer from an unknown page forgets nothing and answers no list`() {
		// Not the list, which would let any page read the user's servers, and
		// not "[]", which MoreSheet reads as "the last one is gone" and sends
		// the TV to the first screen.
		val w = world("https://example.com/")
		assertEquals("", w.bridge.forgetServer(home))
		assertEquals(2, w.servers.all().size)
	}

	/** Each guarded read, by name, and what a trusted page reads from [world]. */
	private val reads: List<Triple<String, (PairingBridge) -> String, String>> =
		listOf(
			Triple("servers", { b -> b.servers() }, "the list"),
			Triple("remembered", { b -> b.remembered() }, "the server in use"),
			Triple("tvAddress", { b -> b.tvAddress() }, "192.168.1.40"),
			Triple("prefix", { b -> b.prefix() }, "192.168.1."),
			Triple("network", { b -> b.network() }, "home"),
			Triple("keepState", { b -> b.keepState(home) }, "{\"origin\":\"$home\"}"),
			Triple("keepList", { b -> b.keepList() }, "{\"series\":[]}"),
			Triple("keepSettings", { b -> b.keepSettings() }, "{\"limit\":0,\"data\":\"no\"}")
		)

	@Test
	fun `an unknown page reads what a TV that knows nothing would, never an exception`() {
		val unknown =
			listOf(
				"https://example.com/",
				"http://192.168.1.23:42144/",
				"https://192.168.1.23:42143/",
				"about:blank",
				"file:///android_asset/pair/other.html",
				null
			)
		for (top in unknown) {
			for ((name, read, _) in reads) {
				val w = world(top)
				val before = w.snapshot()
				val got = read(w.bridge)
				assertEquals("$name from $top", if (name == "servers") "[]" else "", got)
				assertEquals("$name from $top wrote", before, w.snapshot())
			}
		}
	}

	@Test
	fun `the app's own page and a known server's page read as before`() {
		for (top in listOf(asset, "$home/series/3", "$zen/")) {
			for ((name, read, want) in reads) {
				val w = world(top)
				val expected =
					when (name) {
						"servers" -> w.servers.toJson()
						"remembered" -> w.servers.lastUsed()!!.origin
						else -> want
					}
				assertTrue("$name from $top read nothing", expected.isNotEmpty() && expected != "[]")
				assertEquals("$name from $top", expected, read(w.bridge))
			}
			// The list really is the two servers, not an empty one that happens to match.
			assertEquals(2, Regex("\"origin\"").findAll(world(top).bridge.servers()).count())
		}
	}

	@Test
	fun `form and defaultPort stay open, since the user agent and the source already say them`() {
		val w = world("https://example.com/")
		assertEquals("tv", w.bridge.form())
		assertEquals(PairingBridge.DEFAULT_PORT, w.bridge.defaultPort())
	}

	@Test
	fun `the app's own page and a known server's page reach every guarded call`() {
		for (top in listOf(asset, "$home/series/3", "$zen/")) {
			for ((name, call) in guarded) {
				val w = world(top)
				val before = w.snapshot()
				call(w.bridge)
				assertTrue("$name from $top did something", before != w.snapshot())
			}
		}
	}

	@Test
	fun `open and welcome stay open, for the page FORGET has just made unknown`() {
		// FORGET of the server in use, from its own library: the list drops
		// it, and the page then opens the next one, or the first screen for the last.
		val w = world("$home/")
		w.bridge.forgetServer(home)
		w.host.calls.clear()
		w.bridge.open(zen)
		w.bridge.welcome()
		assertEquals(listOf("openServer $zen", "showAsset "), w.host.calls)
		// open still reaches only a server the TV knows.
		w.host.calls.clear()
		w.bridge.open("https://example.com")
		assertEquals(emptyList<String>(), w.host.calls)
	}

	@Test
	fun `the updater's read and CHECK are guarded on the interface too, by the owner's rule (a)`() {
		for (top in listOf("https://example.com/", "about:blank", null)) {
			val w = world(top)
			assertEquals("appUpdate from $top", "", w.bridge.appUpdate())
			w.bridge.appCheck()
			w.bridge.appDownload()
			w.bridge.appInstall()
			assertEquals("the updater from $top", emptyList<String>(), w.host.calls)
		}
		for (top in listOf(asset, "$home/series/3")) {
			val w = world(top)
			assertEquals(FakeHost.STATE, w.bridge.appUpdate())
			w.bridge.appCheck()
			w.bridge.appDownload()
			w.bridge.appInstall()
			assertEquals(listOf("appCheck", "appDownload", "appInstall"), w.host.calls)
		}
	}

	@Test
	fun `forget from a known server's page forgets every server, its own first or not`() {
		// The guard is asked once: once home is gone its page is unknown, and
		// asking again for each server stopped the loop after home.
		val w = world("$home/")
		w.bridge.forget()
		assertEquals(emptyList<Servers.Server>(), w.servers.all())
		assertTrue(w.host.calls.contains("clearCookies $zen"))
	}

	// ---- LOCAL (c1195) ----

	@Test
	fun `servers lists LOCAL only for a page that asks, first, with the device's free bytes`() {
		val w = world("$home/")
		val host =
			object : PairingBridge.Host by w.host {
				override fun freeBytes() = 41_000L
			}
		val bridge = PairingBridge(host, w.servers, w.io)
		assertTrue(!bridge.servers().contains(LOCAL))
		val with = org.json.JSONArray(bridge.servers("local"))
		assertEquals(LOCAL, with.getJSONObject(0).getString("origin"))
		assertEquals(41_000L, with.getJSONObject(0).getLong("free"))
		// Its page never said what it holds: the chapters the app has are not a guess at that.
		assertEquals(-1L, with.getJSONObject(0).getLong("bytes"))
		bridge.holds(LOCAL, "14", "3000")
		val said = org.json.JSONArray(bridge.servers("local")).getJSONObject(0).getLong("bytes")
		assertEquals(3000 + (host.keeper()?.localBytes() ?: 0), said)
		// Anything else is the plain list.
		assertTrue(!bridge.servers("LOCAL").contains(LOCAL))
	}

	@Test
	fun `forgetServer answers in the shape the page asked for`() {
		val w = world("$home/")
		val answer = org.json.JSONArray(w.bridge.forgetServer(zen, "local"))
		assertEquals(listOf(LOCAL, home), (0 until answer.length()).map { answer.getJSONObject(it).getString("origin") })
		assertTrue(!w.bridge.forgetServer(home).contains(LOCAL))
	}

	@Test
	fun `holds is LOCAL's own, and a computer's origin is ignored`() {
		val w = world("$home/")
		w.bridge.holds(home, "9", "9")
		assertEquals(Servers.Holds(), w.servers.holds())
		w.bridge.holds(LOCAL, "14", "not a number")
		assertEquals(Servers.Holds(14, -1), w.servers.holds())
		assertTrue(w.host.calls.contains("serversChanged"))
	}

	@Test
	fun `LOCAL is trusted, opened and renamed like a known server, and FORGET leaves it`() {
		val w = world("$LOCAL/")
		assertTrue(w.bridge.trustsMessage(LOCAL, true))
		w.bridge.open(LOCAL)
		w.bridge.renameServer(LOCAL)
		w.bridge.rename(LOCAL, "Pocket")
		// The hash's encoding is android.net.Uri's, a stub in a JVM test: its start is what is ours.
		assertEquals(3, w.host.calls.size)
		assertEquals("openServer $LOCAL", w.host.calls[0])
		assertTrue(w.host.calls[1].startsWith("showAsset #rename="))
		assertEquals("serversChanged", w.host.calls[2])
		assertEquals("Pocket", w.servers.local()?.tvName)
		w.bridge.forgetServer(LOCAL, "local")
		assertEquals(LOCAL, w.servers.local()?.origin)
	}

	private companion object {
		const val LOCAL = "https://local.tsundoku.invalid"
	}

	// ---- KEEP ON PHONE (c1197) ----

	@Test
	fun `keep queues from a known computer, never from LOCAL or an unknown origin, and asks for notifications`() {
		val w = world("$home/")
		assertEquals("1", w.bridge.keep(home, "3", "[1,2,2]"))
		assertEquals(listOf("askNotifications", "keep $home HOME 3 [1, 2]"), w.host.calls)
		w.host.calls.clear()
		assertEquals("1", w.bridge.keep(zen, "4", "all"))
		assertEquals("keep $zen zen.tailnet.ts.net:8443 4 all", w.host.calls.last())
		w.host.calls.clear()
		for ((origin, series, which) in
			listOf(
				Triple(LOCAL, "3", "all"),
				Triple("https://example.com", "3", "all"),
				Triple(home, "0", "all"),
				Triple(home, "x", "all"),
				Triple(home, "3", "read"),
				Triple(home, "3", "[]"),
				Triple(home, "3", "nonsense")
			)) assertEquals("$origin $series $which", "", w.bridge.keep(origin, series, which))
		assertEquals(emptyList<String>(), w.host.calls)
	}

	@Test
	fun `unkeep takes ids, all and read for a series, and everything only as all`() {
		val w = world("$LOCAL/")
		w.bridge.unkeep(home, "3", "[5]")
		w.bridge.unkeep(home, "3", "read")
		w.bridge.unkeep("", "", "all")
		assertEquals("", w.bridge.unkeep("", "", "read"))
		assertEquals("", w.bridge.unkeep(home, "", "all"))
		assertEquals(listOf("unkeep $home 3 [5]", "unkeep $home 3 read", "unkeep  null all"), w.host.calls)
	}

	@Test
	fun `keepControl takes only its actions, and keepSweep asks every computer or one`() {
		val w = world("$home/")
		w.bridge.keepControl("pause", home, "3")
		w.bridge.keepControl("explode", home, "3")
		w.bridge.keepControl("resume", "", "")
		assertEquals("0", w.bridge.keepSweep("", "deep"))
		assertEquals("0", w.bridge.keepSweep(zen, ""))
		assertEquals("", w.bridge.keepSweep(LOCAL, ""))
		assertEquals(listOf("control pause $home 3", "control resume  null"), w.host.calls.take(2))
		assertEquals(setOf("sweep [$zen, $home] deep", "sweep [$home, $zen] deep").contains(w.host.calls[2]), true)
		assertEquals("sweep [$zen]", w.host.calls[3])
		assertEquals(4, w.host.calls.size)
	}

	@Test
	fun `the keep calls answer as refused on a device with no keeper, as the TV is`() {
		val w = world("$home/")
		val plain =
			object : PairingBridge.Host by w.host {
				override fun keeper(): Keeper? = null
			}
		val bridge = PairingBridge(plain, w.servers, w.io)
		assertEquals("", bridge.keep(home, "3", "all"))
		assertEquals("", bridge.keepState(home))
		assertEquals("", bridge.keepList())
		assertEquals("", bridge.keepSettings())
		assertEquals("", bridge.keepSweep("", ""))
		assertEquals(emptyList<String>(), w.host.calls)
	}
}
