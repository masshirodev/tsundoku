package dev.masshiro.tsundoku.tv

import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.TimeUnit

/**
 * The bridge as messages (BridgeMessages.kt), through the real dispatch: a
 * real [PairingBridge] over [Servers] on an in-memory store, as
 * PairingBridgeTest stands it up, and every message as the listener hands it
 * over (the JSON the page sends, the frame's origin, whether it is the main
 * frame). What `MainActivity` does with it, the listener's registration and
 * the reply through the frame's proxy, is not this test's: a JVM test cannot
 * run the WebView, so that is read from the source and checked on a TV.
 */
class BridgeMessagesTest {
	private class Store : Servers.KeyValue {
		val m = mutableMapOf<String, String>()

		override fun get(key: String) = m[key]

		override fun put(key: String, value: String) {
			m[key] = value
		}

		override fun remove(key: String) {
			m.remove(key)
		}
	}

	private class Updates : PairingBridge.AppUpdates {
		val asked = mutableListOf<String>()

		override fun stateJson() = """{"running":"2026.11.05","phase":"available","checkedAt":1}"""

		override fun check() {
			asked += "check"
		}

		override fun download() {
			asked += "download"
		}

		override fun install() {
			asked += "install"
		}
	}

	private open class Host(val updates: Updates) : PairingBridge.Host {
		val calls = mutableListOf<String>()

		// The listener never reads the top-level URL: a call that did would be
		// deciding by the page, not by the frame.
		override fun topUrl(): String? {
			calls += "topUrl"
			return null
		}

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

		override fun paintSurface(color: Int) {
			calls += "paintSurface"
		}

		override fun showKeyboard() {
			calls += "showKeyboard"
		}

		override fun setEdge(on: Boolean) {
			calls += "setEdge $on"
		}

		override fun updater(): PairingBridge.AppUpdates = updates

		override fun keeper(): Keeper = FakeKeeper(calls)
	}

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

	/** The frame a message came from: what it was told later. */
	private class Frame : PairingBridge.Caller {
		val heard = mutableListOf<String>()

		override fun probed(origin: String, ok: Boolean) {
			heard += "probed $origin $ok"
		}

		override fun followUpdates() {
			heard += "follows updates"
		}
	}

	private val home = "http://192.168.1.23:42143"
	private val zen = "https://zen.tailnet.ts.net:8443"
	private val ads = "https://ads.example"

	private class World(form: Form) {
		val store = Store()
		// A phone has LOCAL, as the phone and tablet app does; a TV has none.
		val servers = Servers(store, if (form == Form.MOBILE) "https://local.tsundoku.invalid" else null) { 1_000L }
		val updates = Updates()
		val host = Host(updates)
		val io = Held()
		val bridge =
			PairingBridge(host, servers, io, form, interfaces = { listOf("wlan0" to "192.168.1.40") }, check = { it.endsWith(":8080") })
		val messages = BridgeMessages(bridge)
		val frame = Frame()

		fun snapshot() = listOf(store.m.toMap(), host.calls.toList(), io.tasks.size, updates.asked.toList(), frame.heard.toList())

		fun send(origin: String?, mainFrame: Boolean, method: String, vararg args: Any?): String? {
			val m = JSONObject().put("id", 7).put("method", method).put("args", JSONArray(args.toList()))
			return messages.answer(m.toString(), origin, mainFrame, frame)
		}
	}

	/** A TV with two servers, on a phone so that the phone-only calls do something too. */
	private fun world(form: Form = Form.MOBILE): World {
		val w = World(form)
		w.servers.add(home)
		w.servers.add(zen)
		w.servers.named(home, "HOME")
		w.host.calls.clear()
		return w
	}

	private fun valueOf(reply: String?): Any? = JSONObject(reply!!).let { if (it.isNull("value")) null else it.getString("value") }

	/**
	 * The card's messages, and every other method a page can name, each with
	 * the arguments a page would send. Every [PairingBridge.Call] is here,
	 * asserted below, so a method added later is in these cases too.
	 */
	private val messages: List<Pair<String, List<Any?>>> =
		listOf(
			"forget" to emptyList(),
			"forgetServer" to listOf(home),
			"servers" to emptyList(),
			"move" to listOf(home, "http://192.168.1.99:42143"),
			"remember" to listOf("http://192.168.1.99:42143"),
			"probe" to listOf("http://192.168.1.1:80"),
			"appDownload" to emptyList(),
			"open" to listOf(zen),
			"welcome" to emptyList(),
			"tvAddress" to emptyList(),
			"prefix" to emptyList(),
			"defaultPort" to emptyList(),
			"remembered" to emptyList(),
			"rename" to listOf(home, "Living room"),
			"named" to listOf(home, "EVIL"),
			"holds" to listOf("https://local.tsundoku.invalid", "3", "4096"),
			"addServer" to emptyList(),
			"renameServer" to listOf(home),
			"form" to emptyList(),
			"network" to emptyList(),
			"surface" to listOf("rgb(1, 2, 3)"),
			"keyboard" to emptyList(),
			"edge" to listOf(true),
			"appUpdate" to emptyList(),
			"appCheck" to emptyList(),
			"appInstall" to emptyList(),
			"keep" to listOf(home, "3", "[1]"),
			"unkeep" to listOf(home, "3", "all"),
			"keepState" to listOf(home),
			"keepList" to emptyList(),
			"keepControl" to listOf("pause", "", ""),
			"keepSettings" to emptyList(),
			"keepSet" to listOf("data", "all"),
			"keepSweep" to listOf("")
		)

	@Test
	fun `the cases name every call the bridge has`() {
		assertEquals(PairingBridge.Call.entries.map { it.wire }.toSet(), messages.map { it.first }.toSet())
	}

	@Test
	fun `a third-party frame inside a known server's page reaches nothing, whatever it asks`() {
		for ((method, args) in messages) {
			val w = world()
			val before = w.snapshot()
			val reply = w.send(ads, false, method, *args.toTypedArray())
			assertNull("$method from a third-party frame was answered", reply)
			assertEquals("$method from a third-party frame did something", before, w.snapshot())
		}
	}

	@Test
	fun `a frame claiming the known server's own origin is refused too`() {
		for (origin in listOf(home, zen, BridgeGuard.ASSET_ORIGIN)) {
			for ((method, args) in messages) {
				val w = world()
				val before = w.snapshot()
				assertNull("$method from a frame at $origin", w.send(origin, false, method, *args.toTypedArray()))
				assertEquals("$method from a frame at $origin", before, w.snapshot())
			}
		}
	}

	@Test
	fun `the card's messages from the known server's main frame act`() {
		val acts =
			mapOf(
				"forget" to { w: World -> w.servers.all().isEmpty() },
				"forgetServer" to { w: World -> w.servers.find(home) == null },
				"move" to { w: World -> w.servers.find("http://192.168.1.99:42143") != null && w.servers.find(home) == null },
				"remember" to { w: World -> w.servers.find("http://192.168.1.99:42143") != null },
				"probe" to { w: World -> w.io.tasks.size == 1 },
				"appDownload" to { w: World -> w.updates.asked == listOf("download") },
				"open" to { w: World -> w.host.calls == listOf("openServer $zen") }
			)
		for ((method, acted) in acts) {
			val w = world()
			val args = messages.first { it.first == method }.second
			w.send(home, true, method, *args.toTypedArray())
			assertTrue("$method from the known server's main frame did not act", acted(w))
		}
		// And `servers` reads the list itself, not an empty one.
		val w = world()
		val list = valueOf(w.send(home, true, "servers")) as String
		assertEquals(w.servers.toJson(), list)
		assertEquals(2, JSONArray(list).length())
	}

	@Test
	fun `the same messages from a third-party main frame are refused as the table says`() {
		for ((method, args) in messages) {
			val w = world()
			val call = PairingBridge.Call.of(method)!!
			if (!call.guarded) continue
			val before = w.snapshot()
			val value = valueOf(w.send(ads, true, method, *args.toTypedArray()))
			assertEquals("$method refused", call.refused, value)
			assertEquals("$method refused did something", before, w.snapshot())
		}
		// The reads a refused page gets are what a TV that knows nothing says.
		val w = world()
		assertEquals("[]", valueOf(w.send(ads, true, "servers")))
		assertEquals("", valueOf(w.send(ads, true, "forgetServer", home)))
		assertEquals("", valueOf(w.send(ads, true, "appUpdate")))
		assertEquals(2, w.servers.all().size)
	}

	@Test
	fun `the app's own page and both known servers reach every guarded call`() {
		for (origin in listOf(BridgeGuard.ASSET_ORIGIN, home, zen)) {
			for ((method, args) in messages) {
				val call = PairingBridge.Call.of(method)!!
				if (!call.guarded) continue
				val w = world()
				val before = w.snapshot()
				val value = valueOf(w.send(origin, true, method, *args.toTypedArray()))
				val did = before != w.snapshot() || (value != null && value != call.refused)
				assertTrue("$method from $origin did nothing", did)
			}
		}
	}

	@Test
	fun `open and welcome still answer the main frame FORGET has just made unknown`() {
		val w = world()
		val left = valueOf(w.send(home, true, "forgetServer", home)) as String
		assertEquals(1, JSONArray(left).length())
		w.host.calls.clear()
		// This page's origin is no longer known: a guarded call is refused...
		assertEquals("[]", valueOf(w.send(home, true, "servers")))
		// ...and the two that take it somewhere still do, in the order it asked.
		w.send(home, true, "open", zen)
		w.send(home, true, "welcome")
		assertEquals(listOf("openServer $zen", "showAsset "), w.host.calls)
		// `open` still reaches only a server the TV knows.
		w.host.calls.clear()
		w.send(home, true, "open", "https://example.com")
		assertEquals(emptyList<String>(), w.host.calls)
	}

	@Test
	fun `the updater's read and CHECK are guarded, by the owner's rule (a)`() {
		val refused = world()
		assertEquals("", valueOf(refused.send(ads, true, "appUpdate")))
		refused.send(ads, true, "appCheck")
		assertEquals(emptyList<String>(), refused.updates.asked)
		// A refused page is not told the updater's changes either.
		assertEquals(emptyList<String>(), refused.frame.heard)

		val trusted = world()
		assertEquals(trusted.updates.stateJson(), valueOf(trusted.send(home, true, "appUpdate")))
		assertEquals(listOf("follows updates"), trusted.frame.heard)
		trusted.send(home, true, "appCheck")
		assertEquals(listOf("check"), trusted.updates.asked)
	}

	@Test
	fun `a probe's answer goes back to the frame that asked, not into the top page`() {
		val w = world()
		w.send(home, true, "probe", "http://192.168.1.1:8080/path")
		w.send(home, true, "probe", "http://192.168.1.2:42143")
		assertEquals(2, w.io.tasks.size)
		// Run out of order, as four probe threads may: each answer is the
		// frame's, by the origin Address.originOf keeps.
		w.io.tasks[1].run()
		w.io.tasks[0].run()
		assertEquals(
			listOf("probed http://192.168.1.2:42143 false", "probed http://192.168.1.1:8080 true"),
			w.frame.heard
		)
		assertFalse(w.host.calls.any { it.startsWith("postProbe") })
	}

	@Test
	fun `an id is answered, by its own id, and no id, an unknown method, or not a message is answered as such`() {
		val w = world()
		val m = JSONObject().put("id", 41).put("method", "servers").put("args", JSONArray())
		assertEquals(41, JSONObject(w.messages.answer(m.toString(), home, true, w.frame)!!).getInt("id"))
		// A write with an id is answered null; without one, nothing.
		assertNull(valueOf(w.send(home, true, "rename", home, "Den")))
		val noId = JSONObject().put("method", "rename").put("args", JSONArray(listOf(home, "Study")))
		assertNull(w.messages.answer(noId.toString(), home, true, w.frame))
		assertEquals("Study", w.servers.find(home)!!.tvName)
		// A method this app does not have: null, and nothing done.
		val before = w.snapshot()
		assertNull(valueOf(w.send(home, true, "deleteEverything")))
		assertEquals(before, w.snapshot())
		// Not a message at all: dropped.
		for (raw in listOf(null, "", "{", "42", "[]", "\"servers\"")) {
			assertNull("$raw", w.messages.answer(raw, home, true, w.frame))
		}
	}

	@Test
	fun `a missing or mistyped argument is read as empty, never an exception`() {
		val w = world()
		val m = JSONObject().put("id", 1).put("method", "forgetServer").put("args", JSONArray(listOf(42)))
		assertEquals(w.servers.toJson(), valueOf(w.messages.answer(m.toString(), home, true, w.frame)))
		assertEquals(2, w.servers.all().size)
		val none = JSONObject().put("id", 2).put("method", "remember")
		assertNull(valueOf(w.messages.answer(none.toString(), home, true, w.frame)))
		assertEquals(2, w.servers.all().size)
	}

	@Test
	fun `the listener never decides by the top-level page`() {
		for ((method, args) in messages) {
			val w = world()
			w.send(home, true, method, *args.toTypedArray())
			w.send(ads, true, method, *args.toTypedArray())
			assertFalse("$method read the top URL", w.host.calls.contains("topUrl"))
		}
	}

	@Test
	fun `every JavaScript interface method is a call in the table, and every call is one`() {
		val annotated =
			PairingBridge::class.java.declaredMethods
				.filter { it.isAnnotationPresent(JavascriptInterface::class.java) }
				.map { it.name }
				.toSet()
		assertEquals(PairingBridge.Call.entries.map { it.wire }.toSet(), annotated)
		assertNotEquals(0, annotated.size)
	}

	@Test
	fun `the pushes are the shapes the page client reads`() {
		assertEquals(
			JSONObject("""{"kind":"probe","origin":"$home","ok":true}""").toString(),
			JSONObject(BridgeMessages.probeMessage(home, true)).toString()
		)
		val update = JSONObject(BridgeMessages.updateMessage("""{"running":"1","phase":"idle","checkedAt":0}"""))
		assertEquals("update", update.getString("kind"))
		assertEquals("idle", update.getJSONObject("state").getString("phase"))
		assertEquals("""{"id":3,"value":null}""", BridgeMessages.reply(3, null))
		assertEquals("""{"id":3,"value":"[]"}""", BridgeMessages.reply(3, "[]"))
	}

	@Test
	fun `a keep whose plan comes later is answered with the message's id, through the frame`() {
		val w = world()
		val posted = mutableListOf<String>()
		var finish: ((String) -> Unit)? = null
		val slow =
			object : Host(w.updates) {
				override fun keeper(): Keeper =
					object : Keeper by FakeKeeper(calls) {
						override fun keep(origin: String, server: String, series: Long, which: Set<Long>?, done: (String) -> Unit) {
							finish = done
						}
					}
			}
		val bridge = PairingBridge(slow, w.servers, w.io, Form.MOBILE)
		val frame =
			object : PairingBridge.Caller {
				override fun probed(origin: String, ok: Boolean) {}

				override fun post(message: String) {
					posted += message
				}
			}
		val m = JSONObject().put("id", 41).put("method", "keep").put("args", JSONArray(listOf(home, "3", "all")))
		assertNull("nothing is answered before the plan is read", BridgeMessages(bridge).answer(m.toString(), home, true, frame))
		finish!!("1")
		finish!!("again")
		assertEquals(1, posted.size)
		assertEquals(41, JSONObject(posted[0]).getInt("id"))
		assertEquals("1", JSONObject(posted[0]).getString("value"))
	}
}
