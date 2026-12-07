package dev.masshiro.tsundoku.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The TV's servers: the list, the launch choice, and the migration
 * from the one `address` an app paired before the list existed kept.
 */
class ServersTest {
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

	private var now = 1_000L
	private val kv = Map()
	private val servers = Servers(kv) { now }

	private val home = "http://192.168.1.23:42143"
	private val zen = "https://zen.tailnet.ts.net:8443"
	private val studio = "http://192.168.1.61:42143"

	@Test
	fun `a TV paired before the update opens the same server, with one in the list`() {
		// Exactly what PairingBridge.remember wrote before the list, and nothing else.
		kv.m["address"] = home
		val list = servers.all()
		assertEquals(listOf(home), list.map { it.origin })
		assertEquals(home, servers.lastUsed()?.origin)
		// Nothing about it asks for pairing again: it counts as opened, so a
		// second server added later does not take launch away from it.
		assertEquals(now, list[0].opened)
		assertEquals("192.168.1.23:42143", list[0].shown)
		// The migration is written once and the old key kept in step.
		assertTrue(kv.m.containsKey("servers"))
		assertEquals(home, kv.m["address"])
		now = 5_000
		assertEquals(1_000L, servers.all()[0].opened)
	}

	@Test
	fun `a TV that never paired has no list and launches the first screen`() {
		assertTrue(servers.all().isEmpty())
		assertNull(servers.lastUsed())
		assertFalse(kv.m.containsKey("servers"))
	}

	@Test
	fun `an unreadable old address migrates to nothing rather than a guess`() {
		kv.m["address"] = "   "
		assertNull(servers.lastUsed())
	}

	@Test
	fun `an answer adds, never replaces, and does not take launch`() {
		kv.m["address"] = home
		now = 2_000
		assertTrue(servers.add(zen))
		assertEquals(setOf(home, zen), servers.all().map { it.origin }.toSet())
		// An add left at the code screen: the library the TV was in still opens on launch.
		assertEquals(home, servers.lastUsed()?.origin)
		assertEquals(home, kv.m["address"])
		// The same origin again is the same server, whatever its spelling.
		assertFalse(servers.add("https://zen.tailnet.ts.net:8443/library"))
		assertEquals(2, servers.all().size)
	}

	@Test
	fun `the first server added on a new TV is the one launch opens`() {
		assertTrue(servers.add(home))
		assertEquals(home, servers.lastUsed()?.origin)
		assertEquals(home, kv.m["address"])
	}

	@Test
	fun `launch opens the last used, and opening one makes it the last used`() {
		servers.add(home)
		servers.add(zen)
		servers.add(studio)
		now = 2_000
		servers.opened(home)
		now = 3_000
		servers.opened(zen)
		assertEquals(zen, servers.lastUsed()?.origin)
		assertEquals(listOf(zen, home, studio), servers.all().map { it.origin })
		now = 4_000
		servers.opened(home)
		assertEquals(listOf(home, zen, studio), servers.all().map { it.origin })
		assertEquals(home, kv.m["address"])
	}

	@Test
	fun `the not-answering screen offers everyone but the one that did not answer, never silently another`() {
		servers.add(home)
		now = 1_100
		servers.add(zen)
		now = 1_200
		servers.add(studio)
		now = 2_000
		servers.opened(zen)
		// Launch's choice is the last used, answering or not: the activity
		// probes it and shows the not-answering screen for it on a failure
		// (MainActivity.onCreate).
		assertEquals(zen, servers.lastUsed()?.origin)
		assertEquals(listOf(studio, home), servers.others(zen).map { it.origin })
	}

	@Test
	fun `two never opened go newest added first`() {
		servers.add(home)
		now = 2_000
		servers.add(zen)
		assertEquals(listOf(zen, home), servers.all().map { it.origin })
	}

	@Test
	fun `a name is the TV's, else the server's, else the host`() {
		servers.add(zen)
		assertEquals("zen.tailnet.ts.net:8443", servers.find(zen)?.shown)
		servers.named(zen, " zen ")
		assertEquals("ZEN", servers.find(zen)?.shown)
		servers.rename(zen, "  Masshiro's  ")
		assertEquals("Masshiro's", servers.find(zen)?.shown)
		assertEquals("ZEN", servers.find(zen)?.name)
		// Emptied, the server's own name comes back.
		servers.rename(zen, "   ")
		assertEquals("ZEN", servers.find(zen)?.shown)
		assertEquals("", servers.find(zen)?.tvName)
	}

	@Test
	fun `a name that would break a line or a field is kept whole`() {
		servers.add(zen)
		servers.rename(zen, "a\tb\\c\nd")
		assertEquals("a b\\c d", servers.find(zen)?.tvName)
		servers.rename(zen, "x\\ty")
		val again = Servers(kv) { now }
		assertEquals("x\\ty", again.find(zen)?.tvName)
	}

	@Test
	fun `encode and decode are each other's inverse`() {
		val list =
			listOf(
				Servers.Server(home, "ZEN", "Living\\room", 5, 1),
				Servers.Server(zen, "", "", 0, 2)
			)
		assertEquals(list, Servers.decode(Servers.encode(list)))
		assertEquals(Servers.encode(list), Servers.encode(Servers.decode(Servers.encode(list))))
	}

	@Test
	fun `a line that cannot be read is dropped, and the rest still open`() {
		kv.m["servers"] = "not an origin at all\t\t\t\t\n$home\tZEN\t\t7\t1\n\n"
		assertEquals(listOf(home), servers.all().map { it.origin })
	}

	@Test
	fun `forget removes it, and forgetting the last leaves the first screen`() {
		servers.add(home)
		servers.add(zen)
		now = 2_000
		servers.opened(zen)
		assertTrue(servers.forget(zen))
		assertEquals(listOf(home), servers.all().map { it.origin })
		assertEquals(home, kv.m["address"])
		assertFalse(servers.forget(zen))
		assertTrue(servers.forget(home))
		assertNull(servers.lastUsed())
		// An older APK installed over this one finds nothing either.
		assertFalse(kv.m.containsKey("address"))
		// And the empty list stays empty: the old key is gone, so nothing migrates back.
		assertTrue(servers.all().isEmpty())
	}

	@Test
	fun `a server that moved keeps the TV's name and its place`() {
		servers.add(home)
		servers.named(home, "ZEN")
		servers.rename(home, "Living room")
		now = 2_000
		servers.opened(home)
		val moved = "http://192.168.1.99:42143"
		assertTrue(servers.move(home, moved))
		val s = servers.find(moved)!!
		assertEquals("Living room", s.tvName)
		assertEquals("", s.name)
		assertEquals(2_000L, s.opened)
		assertNull(servers.find(home))
		assertEquals(moved, kv.m["address"])
	}

	@Test
	fun `moving onto an address already in the list keeps that entry`() {
		servers.add(home)
		servers.rename(home, "Living room")
		servers.add(zen)
		assertTrue(servers.move(home, zen))
		assertEquals(listOf(zen), servers.all().map { it.origin })
		assertEquals("Living room", servers.find(zen)?.tvName)
		assertFalse(servers.move(zen, zen))
	}

	@Test
	fun `every change to an origin not in the list is refused`() {
		servers.add(home)
		assertFalse(servers.opened(zen))
		assertFalse(servers.rename(zen, "x"))
		assertFalse(servers.named(zen, "x"))
		assertFalse(servers.move(zen, studio))
		assertEquals(1, servers.all().size)
	}

	@Test
	fun `the pages read the list as JSON, the one in use first`() {
		servers.add(home)
		servers.add(zen)
		now = 2_000
		servers.opened(zen)
		servers.rename(zen, "Masshiro's \"own\"")
		assertEquals(
			"[{\"origin\":\"https://zen.tailnet.ts.net:8443\",\"name\":\"\",\"tvName\":\"Masshiro's \\\"own\\\"\"," +
				"\"shown\":\"Masshiro's \\\"own\\\"\",\"opened\":2000,\"inUse\":true}," +
				"{\"origin\":\"http://192.168.1.23:42143\",\"name\":\"\",\"tvName\":\"\"," +
				"\"shown\":\"192.168.1.23:42143\",\"opened\":0,\"inUse\":false}]",
			servers.toJson()
		)
		assertEquals("[]", Servers(Map()).toJson())
	}

	@Test
	fun `json escapes what would end the string or the script`() {
		assertEquals("\"a\\\"b\\\\c\\n\\u2028\"", json("a\"b\\c\n "))
	}

	@Test
	fun `an entry stored with its scheme's own port is read without it`() {
		kv.put("servers", "https://lib.example.com:443\tLIB\t\t5\t5")
		assertEquals(listOf("https://lib.example.com"), servers.all().map { it.origin })
		assertEquals("LIB", servers.find("https://lib.example.com/")?.name)
	}

	@Test
	fun `a mixed-case entry reads back lower case, and is found by its page's origin`() {
		kv.put("servers", "http://Zen.Local:42143\tZEN\t\t5\t5")
		assertEquals(listOf("http://zen.local:42143"), servers.all().map { it.origin })
		assertEquals("ZEN", servers.find("http://zen.local:42143/")?.name)
		assertTrue(servers.opened("http://zen.local:42143"))
		assertTrue(kv.m["servers"]!!.startsWith("http://zen.local:42143\t"))
		assertEquals("http://zen.local:42143", kv.m["address"])
	}

	@Test
	fun `an address added with capitals is stored lower case`() {
		assertTrue(servers.add("HTTP://Zen.local:42143"))
		assertFalse(servers.add("http://zen.local:42143"))
		assertEquals(listOf("http://zen.local:42143"), servers.all().map { it.origin })
	}

	@Test
	fun `two entries that differ only in case are one server, the one opened last winning`() {
		// The capitalised one was opened last; the lower-case one holds the TV's name.
		kv.put(
			"servers",
			"http://zen.local:42143\tZEN\tSTUDY\t5\t1\n" +
				"http://Zen.local:42143\t\t\t9\t2\n" +
				home + "\tHOME\t\t7\t3"
		)
		val list = servers.all()
		assertEquals(listOf("http://zen.local:42143", home), list.map { it.origin })
		val zen = list.first()
		assertEquals(9L, zen.opened)
		assertEquals(2L, zen.added)
		// Names the winner lacked come across from its twin.
		assertEquals("ZEN", zen.name)
		assertEquals("STUDY", zen.tvName)
	}

	@Test
	fun `a twin's names never overwrite the winner's own`() {
		kv.put(
			"servers",
			"http://zen.local:42143\tOLD\tOLDTV\t5\t1\n" +
				"http://ZEN.local:42143\tNEW\tNEWTV\t9\t2"
		)
		val zen = servers.all().single()
		assertEquals("NEW", zen.name)
		assertEquals("NEWTV", zen.tvName)
		assertEquals(9L, zen.opened)
	}

	// ---- LOCAL, THIS PHONE's own library (c1195) ----

	private val localOrigin = "https://local.tsundoku.invalid"
	private val phone = Servers(kv, localOrigin) { now }

	@Test
	fun `the TV has no LOCAL, and a phone's LOCAL is never a line of the list`() {
		assertNull(servers.local())
		assertFalse(servers.isLocal(localOrigin))
		assertEquals(localOrigin, phone.local()?.origin)
		phone.add(home)
		// Neither added, nor moved onto, nor forgotten: it has no address.
		assertFalse(phone.add(localOrigin))
		assertFalse(phone.move(home, localOrigin))
		assertFalse(phone.move(localOrigin, studio))
		assertFalse(phone.forget(localOrigin))
		assertFalse(phone.named(localOrigin, "EVIL"))
		assertEquals(listOf(home), phone.all().map { it.origin })
		assertEquals(listOf(home), phone.others(localOrigin).map { it.origin })
		assertFalse(kv.m["servers"].orEmpty().contains("local"))
	}

	@Test
	fun `LOCAL is found, opened, renamed and emptied back like a computer`() {
		assertEquals(localOrigin, phone.find(localOrigin)?.origin)
		assertEquals("", phone.find(localOrigin)?.tvName)
		assertTrue(phone.rename(localOrigin, "  Pocket  "))
		assertEquals("Pocket", phone.local()?.tvName)
		// The same name again changes nothing.
		assertFalse(phone.rename(localOrigin, "Pocket"))
		assertTrue(phone.rename(localOrigin, ""))
		assertEquals("", phone.local()?.tvName)
		now = 50
		assertTrue(phone.opened(localOrigin))
		assertEquals(50L, phone.local()?.opened)
	}

	@Test
	fun `launch opens LOCAL only when it was opened after every computer`() {
		// A new install: nothing paired, LOCAL never opened. Nothing is the last
		// used, and launch opens LOCAL anyway (`launch`, below).
		assertNull(phone.lastUsed())
		now = 10
		phone.opened(localOrigin)
		assertEquals(localOrigin, phone.lastUsed()?.origin)
		// A computer added but never opened does not take launch from LOCAL...
		now = 20
		phone.add(home)
		assertEquals(localOrigin, phone.lastUsed()?.origin)
		// ...its library opening does.
		now = 30
		phone.opened(home)
		assertEquals(home, phone.lastUsed()?.origin)
		now = 40
		phone.opened(localOrigin)
		assertEquals(localOrigin, phone.lastUsed()?.origin)
	}

	@Test
	fun `a LOCAL never opened loses launch even to a computer never opened`() {
		phone.add(home)
		assertEquals(home, phone.lastUsed()?.origin)
	}

	@Test
	fun `a new install launches into LOCAL, and the TV with nothing paired into the first screen`() {
		assertEquals(localOrigin, phone.launch()?.origin)
		assertTrue(phone.isLocal(phone.launch()?.origin))
		// The TV has no LOCAL: nothing paired is still the first screen, and
		// a server paired is what it opens.
		assertNull(servers.launch())
		servers.add(zen)
		assertEquals(zen, servers.launch()?.origin)
	}

	@Test
	fun `launch is the last used whenever there is one, LOCAL never opened included`() {
		// A computer paired and never opened still wins, as it did before LOCAL.
		phone.add(home)
		assertEquals(home, phone.launch()?.origin)
		now = 10
		phone.opened(localOrigin)
		assertEquals(localOrigin, phone.launch()?.origin)
		now = 20
		phone.opened(home)
		assertEquals(home, phone.launch()?.origin)
	}

	@Test
	fun `what LOCAL holds is kept as its page last said`() {
		assertEquals(Servers.Holds(-1, -1), phone.holds())
		assertTrue(phone.held(14, 3_400_000_000))
		assertFalse(phone.held(14, 3_400_000_000))
		assertEquals(Servers.Holds(14, 3_400_000_000), phone.holds())
		// Held, then renamed and opened: each keeps the others.
		phone.rename(localOrigin, "Pocket")
		phone.opened(localOrigin)
		assertEquals(Servers.Holds(14, 3_400_000_000), phone.holds())
		assertEquals("Pocket", phone.local()?.tvName)
		// The TV holds nothing and is never written.
		assertFalse(servers.held(1, 1))
	}

	@Test
	fun `a backslash in LOCAL's name survives its line`() {
		phone.rename(localOrigin, "a\\b")
		phone.held(3, 4)
		assertEquals("a\\b", phone.local()?.tvName)
		assertEquals(Servers.Holds(3, 4), phone.holds())
	}

	@Test
	fun `a page that asks for LOCAL gets it first, always, and one that does not never sees it`() {
		now = 10
		phone.add(home)
		phone.opened(home)
		now = 20
		phone.add(zen)
		phone.opened(zen)
		phone.held(14, 2048)
		val plain = org.json.JSONArray(phone.toJson())
		assertEquals(listOf(zen, home), (0 until plain.length()).map { plain.getJSONObject(it).getString("origin") })
		assertFalse(plain.getJSONObject(0).has("local"))

		val with = org.json.JSONArray(phone.toJson(withLocal = true, free = 41_000))
		val origins = (0 until with.length()).map { with.getJSONObject(it).getString("origin") }
		assertEquals(listOf(localOrigin, zen, home), origins)
		val here = with.getJSONObject(0)
		assertTrue(here.getBoolean("local"))
		assertFalse(here.getBoolean("inUse"))
		assertEquals(14L, here.getLong("series"))
		assertEquals(2048L, here.getLong("bytes"))
		assertEquals(41_000L, here.getLong("free"))
		// Named by the page: "" until renamed.
		assertEquals("", here.getString("shown"))
		assertTrue(with.getJSONObject(1).getBoolean("inUse"))

		// LOCAL opened last: still first, and now the one in use.
		now = 30
		phone.opened(localOrigin)
		val after = org.json.JSONArray(phone.toJson(withLocal = true))
		assertEquals(localOrigin, after.getJSONObject(0).getString("origin"))
		assertTrue(after.getJSONObject(0).getBoolean("inUse"))
		assertEquals(1, (0 until after.length()).count { after.getJSONObject(it).getBoolean("inUse") })
		// The TV, asked the same, has no LOCAL to give.
		assertFalse(servers.toJson(withLocal = true).contains("local"))
	}
}
