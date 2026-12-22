package dev.masshiro.tsundoku.tv

import dev.masshiro.tsundoku.tv.KeepQueue.Decision
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * KEEP ON PHONE's queue and its rules (KeepQueue.kt; doc/OFFLINE.md, "Kept
 * on the phone"), with the owner's five rules of 2026-11-30 among them: out
 * of room waits and never fails, THE FILE CHANGED is a routine re-copy.
 */
class KeepQueueTest {
	private val zen = "https://zen.tailnet.ts.net:8443"
	private val home = "http://192.168.1.23:42143"
	private val mb = 1024L * 1024
	private val plenty = 100 * KeepQueue.GB
	private var now = 1_000L

	private fun item(id: Long, bytes: Long = 20 * mb, version: String = "v1", read: Boolean = false) =
		KeepQueue.Plan(
			id,
			listOf(id),
			"CH. $id",
			version,
			bytes,
			read,
			listOf(KeepQueue.FileRef("/api/entries/$id/pages", "manifest.json"), KeepQueue.FileRef("/api/entries/$id/pages/0?v=$version", "p0"))
		)

	private fun plan(vararg items: KeepQueue.Plan, id: Long = 12, unit: String = "chapter") =
		KeepQueue.SeriesPlan(id, "An invented series", "manga", unit, items.toList())

	private fun KeepQueue.copyNext(network: String = KeepQueue.NET_WIFI, free: Long = plenty): KeepQueue.Queued {
		val d = next(network, free, now)
		assertTrue("expected a copy, got $d", d is Decision.Copy)
		val q = (d as Decision.Copy).item
		copied(q, q.plan.bytes, now)
		return q
	}

	@Test
	fun `picks copy in the order they were picked, and count as kept only when whole`() {
		val q = KeepQueue()
		assertEquals(2, q.pick(zen, "ZEN", plan(item(1), item(2), item(3)), setOf(3, 1), now))
		assertEquals(1, q.pick(home, "HOME", plan(item(9), id = 4), setOf(9), now))
		assertTrue(q.kept.isEmpty())
		assertEquals(listOf(1L, 3L, 9L), (1..3).map { q.copyNext().id })
		assertEquals(3, q.kept.size)
		assertEquals(Decision.Idle, q.next(KeepQueue.NET_WIFI, plenty, now))
	}

	@Test
	fun `an item already kept at its version or already queued is not queued twice`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1), item(2)), null, now)
		q.copyNext()
		assertEquals(0, q.pick(zen, "ZEN", plan(item(1), item(2)), null, now))
		assertEquals(1, q.queue.size)
	}

	@Test
	fun `the limit stops the queue before the first item that does not fit, and nothing kept goes`() {
		val q = KeepQueue()
		q.limit = 4 * KeepQueue.GB
		q.pick(zen, "ZEN", plan(item(1, 3 * KeepQueue.GB), item(2, 2 * KeepQueue.GB), item(3, 1)), null, now)
		q.copyNext()
		// Item 3 would fit, but the queue stops before the first that does not: it is in order.
		assertEquals(Decision.Wait(KeepQueue.WAIT_LIMIT), q.next(KeepQueue.NET_WIFI, plenty, now))
		assertEquals("limit", q.waiting)
		assertEquals(1, q.kept.size)
		// Removing anything lets it go on.
		q.remove(zen, 12, setOf(1L))
		assertEquals(2L, q.copyNext().id)
		// NONE is no limit.
		q.limit = 0
		assertEquals(3L, q.copyNext().id)
	}

	@Test
	fun `the phone keeps its 2 GB free whatever the limit`() {
		val q = KeepQueue()
		q.limit = 0
		q.pick(zen, "ZEN", plan(item(1, 600 * mb)), null, now)
		assertEquals(Decision.Wait(KeepQueue.WAIT_FULL), q.next(KeepQueue.NET_WIFI, KeepQueue.RESERVE + 500 * mb, now))
		assertTrue(q.next(KeepQueue.NET_WIFI, KeepQueue.RESERVE + 700 * mb, now) is Decision.Copy)
		// A device that cannot say its free space is asked only the limit.
		assertTrue(q.next(KeepQueue.NET_WIFI, -1, now) is Decision.Copy)
	}

	@Test
	fun `a failure is tried three times in all, waiting longer, while the queue moves on`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1), item(2)), null, now)
		val first = (q.next(KeepQueue.NET_WIFI, plenty, now) as Decision.Copy).item
		q.failed(first, KeepQueue.REASON_OFFLINE, now)
		// The queue moves on to the next.
		assertEquals(2L, q.copyNext().id)
		assertEquals(Decision.Wait(KeepQueue.WAIT_RETRY, now + 30_000), q.next(KeepQueue.NET_WIFI, plenty, now))
		for ((i, wait) in KeepQueue.BACKOFF_MS.withIndex()) {
			assertFalse(first.failed)
			now = first.nextAt
			assertEquals(first, (q.next(KeepQueue.NET_WIFI, plenty, now) as Decision.Copy).item)
			q.failed(first, KeepQueue.REASON_OFFLINE, now)
			if (i < KeepQueue.BACKOFF_MS.size - 1) assertEquals(now + KeepQueue.BACKOFF_MS[i + 1], first.nextAt)
			assertTrue(wait > 0)
		}
		assertTrue(first.failed)
		// Three tries in all, as the computer's queue counts them (MAX_TRIES).
		assertEquals(3, first.tries)
		assertEquals(Decision.Idle, q.next(KeepQueue.NET_WIFI, plenty, now))
		val state = JSONObject(q.stateJson(zen, plenty, KeepQueue.NET_WIFI, null))
		assertEquals("failed", state.getJSONObject("series").getJSONObject("12").getJSONObject("items").getJSONObject("1").getString("s"))
		assertEquals("offline", state.getJSONObject("series").getJSONObject("12").getJSONObject("items").getJSONObject("1").getString("r"))
		// The computer answering again puts it back in line at once.
		q.answered(zen)
		assertEquals(1L, q.copyNext().id)
	}

	@Test
	fun `gone from the computer is final at once, and TRY AGAIN puts a failure back`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1)), null, now)
		val it = (q.next(KeepQueue.NET_WIFI, plenty, now) as Decision.Copy).item
		q.failed(it, KeepQueue.REASON_GONE, now)
		assertTrue(it.failed)
		q.answered(zen)
		assertTrue("gone is not offline: the computer answering does not retry it", it.failed)
		q.retry(zen, 12)
		assertFalse(it.failed)
		assertEquals(0, it.tries)
	}

	@Test
	fun `THE FILE CHANGED copies the new version and is never a failure`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1)), null, now)
		val it = (q.next(KeepQueue.NET_WIFI, plenty, now) as Decision.Copy).item
		q.changed(it, item(1, version = "v2"))
		assertEquals(0, it.tries)
		assertFalse(it.failed)
		q.copyNext()
		assertEquals("v2", q.kept.single().version)
	}

	@Test
	fun `a newer copy is queued again and the old one stays kept and counted until it is whole`() {
		val q = KeepQueue()
		q.limit = 4 * KeepQueue.GB
		q.pick(zen, "ZEN", plan(item(1, 3 * KeepQueue.GB)), null, now)
		q.copyNext()
		assertEquals(1, q.refresh(zen, plan(item(1, 3 * KeepQueue.GB, version = "v2"))))
		assertEquals(1, q.kept.size)
		val state = JSONObject(q.stateJson(zen, plenty, KeepQueue.NET_WIFI, null))
		val row = state.getJSONObject("series").getJSONObject("12").getJSONObject("items").getJSONObject("1")
		assertEquals("kept", row.getString("s"))
		assertEquals(-1.0, row.getDouble("newer"), 0.0)
		// A re-copy replaces what is counted: the limit does not hold it back.
		val d = q.next(KeepQueue.NET_WIFI, plenty, now) as Decision.Copy
		assertTrue(d.item.recopy)
		val during = JSONObject(q.stateJson(zen, plenty, KeepQueue.NET_WIFI, KeepQueue.Progress(KeepQueue.keyOf(zen, 12, 1), 0.4)))
		assertEquals(0.4, during.getJSONObject("series").getJSONObject("12").getJSONObject("items").getJSONObject("1").getDouble("newer"), 1e-9)
		q.copied(d.item, 3 * KeepQueue.GB, now)
		assertEquals("v2", q.kept.single().version)
	}

	@Test
	fun `a series kept whole takes what the computer adds later, and a pick does not`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1)), null, now)
		q.pick(zen, "ZEN", plan(item(5), id = 13), setOf(5), now)
		q.copyNext()
		q.copyNext()
		assertEquals(1, q.refresh(zen, plan(item(1), item(2))))
		assertEquals(0, q.refresh(zen, plan(item(5), item(6), id = 13)))
		assertEquals(2L, q.copyNext().id)
		// REMOVE ALL stops the following.
		q.remove(zen, 12, KeepQueue.ALL)
		assertNull(q.seriesOf(zen, 12))
	}

	@Test
	fun `pause holds the queue, a series' pause holds only it, and both survive a reload`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1)), null, now)
		q.pick(zen, "ZEN", plan(item(5), id = 13), null, now)
		q.pause(zen, 12)
		assertEquals(5L, (q.next(KeepQueue.NET_WIFI, plenty, now) as Decision.Copy).item.id)
		q.pause(zen, null)
		val back = KeepQueue.fromJson(q.toJson())
		assertEquals(Decision.Wait(KeepQueue.WAIT_PAUSED), back.next(KeepQueue.NET_WIFI, plenty, now))
		assertEquals(0, back.unpausedWork())
		back.resume(zen, null)
		assertEquals(2, back.unpausedWork())
		assertEquals(1L, back.copyNext().id)
	}

	@Test
	fun `mobile data waits by default, CHAPTERS holds episodes, and COPY NOW ON DATA runs once`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1, 1200 * mb), id = 30, unit = "episode"), null, now)
		q.pick(zen, "ZEN", plan(item(2)), null, now)
		assertEquals(Decision.Wait(KeepQueue.WAIT_WIFI), q.next(KeepQueue.NET_DATA, plenty, now))
		q.set("data", KeepQueue.DATA_CHAPTERS)
		assertEquals(2L, q.copyNext(KeepQueue.NET_DATA).id)
		assertEquals(Decision.Wait(KeepQueue.WAIT_WIFI), q.next(KeepQueue.NET_DATA, plenty, now))
		q.dataOnce = true
		assertEquals(1L, q.copyNext(KeepQueue.NET_DATA).id)
		assertFalse("an emptied queue ends COPY NOW ON DATA", q.dataOnce)
		assertEquals(Decision.Wait(KeepQueue.WAIT_OFFLINE), KeepQueue().also { it.pick(zen, "", plan(item(1)), null, now) }.next(KeepQueue.NET_NONE, plenty, now))
	}

	@Test
	fun `removing takes ids, what was read, a series, or everything`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1, read = true), item(2), item(3)), null, now)
		q.copyNext()
		q.copyNext()
		val read = q.remove(zen, 12, KeepQueue.READ)
		assertEquals(listOf(1L), read.kept.map { it.id })
		val ids = q.remove(zen, 12, setOf(2L, 3L))
		assertEquals(listOf(2L), ids.kept.map { it.id })
		assertEquals(listOf(3L), ids.queued.map { it.id })
		q.pick(home, "HOME", plan(item(9), id = 4), null, now)
		q.copyNext()
		val all = q.remove("", null, KeepQueue.ALL)
		assertEquals(1, all.kept.size)
		assertTrue(q.series.isEmpty() && q.kept.isEmpty() && q.queue.isEmpty())
	}

	@Test
	fun `hidden takes a series off the phone, files, queue and name`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1), item(2)), null, now)
		q.copyNext()
		val gone = q.hidden(zen, setOf(12L))
		assertEquals(1, gone.kept.size)
		assertEquals(1, gone.queued.size)
		assertTrue(q.series.isEmpty())
		assertFalse(q.listJson(plenty, KeepQueue.NET_WIFI).contains("An invented series"))
	}

	@Test
	fun `STOP AND REMOVE takes the waiting items and what was kept since the pick`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1)), setOf(1), now)
		q.copyNext()
		now = 5_000
		q.pick(zen, "ZEN", plan(item(1), item(2), item(3)), setOf(2, 3), now)
		q.copyNext()
		val went = q.stop(zen, 12)
		assertEquals(listOf(2L), went.kept.map { it.id })
		assertEquals(listOf(3L), went.queued.map { it.id })
		assertEquals(listOf(1L), q.kept.map { it.id })
	}

	@Test
	fun `keepState says the meter, the batch and each item`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1), item(2), item(3)), null, now)
		q.pick(home, "HOME", plan(item(9), id = 4), null, now)
		q.copyNext()
		val copying = (q.next(KeepQueue.NET_WIFI, plenty, now) as Decision.Copy).item
		val s = JSONObject(q.stateJson(zen, 50 * KeepQueue.GB, KeepQueue.NET_WIFI, KeepQueue.Progress(KeepQueue.keyOf(zen, 12, copying.id), 0.62)))
		assertEquals(KeepQueue.DEFAULT_LIMIT, s.getLong("limit"))
		assertEquals(KeepQueue.RESERVE, s.getLong("reserve"))
		assertEquals(20 * mb, s.getLong("kept"))
		assertEquals(50 * KeepQueue.GB, s.getLong("free"))
		assertEquals("no", s.getString("data"))
		val queue = s.getJSONObject("queue")
		assertEquals(4, queue.getInt("items"))
		assertEquals(1, queue.getInt("done"))
		assertEquals(2, queue.getInt("series"))
		assertTrue(queue.isNull("waiting"))
		assertEquals("wifi", queue.getString("network"))
		val series = s.getJSONObject("series")
		assertFalse("only this computer's series", series.has("4"))
		val z = series.getJSONObject("12")
		assertTrue(z.getBoolean("whole"))
		assertEquals(1, z.getInt("kept"))
		assertEquals(3, z.getInt("queued"))
		assertEquals(1, z.getInt("done"))
		val items = z.getJSONObject("items")
		assertEquals("kept", items.getJSONObject("1").getString("s"))
		assertEquals("copying", items.getJSONObject("2").getString("s"))
		assertEquals(0.62, items.getJSONObject("2").getDouble("p"), 1e-9)
		assertEquals("waiting", items.getJSONObject("3").getString("s"))
		q.pause(zen, 12)
		val held = JSONObject(q.stateJson(zen, plenty, KeepQueue.NET_WIFI, null))
		assertEquals("paused", held.getJSONObject("series").getJSONObject("12").getJSONObject("items").getJSONObject("3").getString("s"))
	}

	@Test
	fun `the batch resets when a pick lands in an empty queue`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1), item(2)), null, now)
		q.copyNext()
		q.copyNext()
		val empty = JSONObject(q.stateJson(zen, plenty, KeepQueue.NET_WIFI, null)).getJSONObject("queue")
		assertEquals(0, empty.getInt("items"))
		q.pick(zen, "ZEN", plan(item(1), item(2), item(3)), setOf(3), now)
		assertEquals(1, q.batch.items)
		assertEquals(0, q.batch.done)
	}

	@Test
	fun `keepList is every computer's series, largest first, with its server`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1, 10 * mb)), null, now)
		q.pick(home, "HOME", plan(item(9, 90 * mb), id = 4), null, now)
		q.copyNext()
		q.copyNext()
		val l = JSONObject(q.listJson(plenty, KeepQueue.NET_WIFI))
		val rows = l.getJSONArray("series")
		assertEquals(2, rows.length())
		assertEquals(home, rows.getJSONObject(0).getString("origin"))
		assertEquals("HOME", rows.getJSONObject(0).getString("server"))
		assertEquals(90 * mb, rows.getJSONObject(0).getLong("bytes"))
		assertEquals("An invented series", rows.getJSONObject(1).getString("title"))
		assertEquals("chapter", rows.getJSONObject(1).getString("unit"))
	}

	@Test
	fun `settings take only the offered values`() {
		val q = KeepQueue()
		val fresh = JSONObject(q.settingsJson())
		assertEquals(16 * KeepQueue.GB, fresh.getLong("limit"))
		assertEquals("no", fresh.getString("data"))
		assertTrue(q.set("limit", (4 * KeepQueue.GB).toString()))
		assertFalse(q.set("limit", "12345"))
		assertTrue(q.set("limit", "0"))
		assertFalse(q.set("data", "sometimes"))
		assertTrue(q.set("data", "all"))
		assertFalse(q.set("colour", "red"))
		assertEquals(0L, KeepQueue.fromJson(q.toJson()).limit)
	}

	@Test
	fun `the save round-trips, and a broken one is an empty queue`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1, read = true), item(2)), null, now)
		q.copyNext()
		val first = q.queue.single()
		q.failed(first, KeepQueue.REASON_OFFLINE, now)
		val back = KeepQueue.fromJson(q.toJson())
		assertEquals(q.toJson(), back.toJson())
		assertEquals(1, back.queue.single().tries)
		assertTrue(back.kept.single().read)
		assertTrue(KeepQueue.fromJson("not json").series.isEmpty())
		assertTrue(KeepQueue.fromJson(null).queue.isEmpty())
	}

	@Test
	fun `reconcile drops what is no longer on disk`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1), item(2)), setOf(1, 2), now)
		q.copyNext()
		q.copyNext()
		val missing = q.reconcile { it.id == 1L }
		assertEquals(listOf(2L), missing.map { it.id })
		assertEquals(listOf(1L), q.kept.map { it.id })
	}

	@Test
	fun `a plan with an unsafe file name or address is no plan at all`() {
		val good =
			"""{"id":12,"title":"T","kind":"novel","unit":"book","items":[{"id":3,"entries":[3,4],"label":"THE BOOK","version":"v","bytes":-1,"read":false,"files":[{"url":"/api/series/12/epub?v=v","as":"book.epub"}]}]}"""
		val p = KeepQueue.parsePlan(good)!!
		assertEquals("book", p.unit)
		assertEquals(listOf(3L, 4L), p.items.single().entries)
		assertEquals(-1L, p.items.single().bytes)
		for (bad in listOf("../x", "a/b", "", "item.json", ".hidden")) assertNull(bad, KeepQueue.parsePlan(good.replace("book.epub", bad)))
		for (bad in listOf("//evil.example/x", "https://evil.example/x", "api/x")) assertNull(bad, KeepQueue.parsePlan(good.replace("/api/series/12/epub?v=v", bad)))
		assertNull(KeepQueue.parsePlan("""{"id":1}"""))
		assertNull(KeepQueue.parsePlan(null))
	}

	// ---- THIS PHONE's own downloads, in the same queue (doc/OFFLINE.md, "Downloaded on this phone") ----

	private fun mine(id: Long, bytes: Long = 20 * mb, path: String = "Made Up (EN)/A Strip/Ch. $id.cbz", stamp: String = "one") =
		KeepQueue.localPlan(
			JSONObject()
				.put("id", id).put("path", path).put("bytes", bytes)
				.put("head", "POST\n/dalvik\n").put("body", "cGFzc3dvcmQ=").put("info", "<ComicInfo/>")
				.put("stamp", stamp)
		)!!

	private fun KeepQueue.order() = queue.map { (if (it.origin == KeepQueue.LOCAL) "local " else "") + it.id }

	@Test
	fun `LOCAL's chapters stand in the one queue, and change places among themselves alone`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1)), null, now)
		assertTrue(q.local(listOf(7, 8), listOf(mine(7), mine(8))).left.isEmpty())
		q.pick(zen, "ZEN", plan(item(1), item(2)), null, now)
		assertEquals(listOf("1", "local 7", "local 8", "2"), q.order())
		// TO THE TOP in LOCAL, and a third: the computer's keep their places.
		q.local(listOf(8, 7, 9), listOf(mine(9)))
		assertEquals(listOf("1", "local 8", "local 7", "2", "local 9"), q.order())
		assertEquals(5, q.batch.items)
	}

	@Test
	fun `the same word said twice changes nothing, and what LOCAL no longer lists leaves`() {
		val q = KeepQueue()
		q.local(listOf(7, 8), listOf(mine(7), mine(8)))
		q.failed(q.queue.first(), KeepQueue.REASON_ERROR, now)
		val before = q.toJson()
		assertTrue(q.local(listOf(7, 8), listOf(mine(7))).left.isEmpty())
		assertEquals(before, q.toJson())
		assertEquals(listOf(9L), q.unknown(listOf(7, 8, 9)))
		assertEquals(listOf(7L), q.local(listOf(8), emptyList()).left.map { it.id })
		assertEquals(listOf("local 8"), q.order())
		// A chapter it was never told how to fetch is not made up.
		q.local(listOf(8, 9), emptyList())
		assertEquals(listOf("local 8"), q.order())
	}

	@Test
	fun `LOCAL's word says whether it changed anything, and only then is a stopped queue to look again`() {
		val q = KeepQueue()
		assertTrue("added", q.local(listOf(7, 8, 9), listOf(mine(7), mine(8), mine(9))).changed)
		assertFalse("the same", q.local(listOf(7, 8, 9), emptyList()).changed)
		assertFalse("the same, and how to fetch it", q.local(listOf(7, 8, 9), listOf(mine(7))).changed)
		assertFalse("one it doesn't know", q.local(listOf(7, 8, 9, 10), emptyList()).changed)
		assertTrue("another extension", q.local(listOf(7, 8, 9), listOf(mine(7, stamp = "two"))).changed)
		assertTrue("another order", q.local(listOf(8, 7, 9), emptyList()).changed)
		assertTrue("one gone", q.local(listOf(8, 9), emptyList()).changed)
		q.fetched(q.queue.first(), mb)
		assertFalse("one that landed, still listed", q.local(listOf(8, 9), emptyList()).changed)
		assertTrue("the last gone", q.local(emptyList(), emptyList()).changed)
		assertFalse("and nothing", q.local(emptyList(), emptyList()).changed)
	}

	@Test
	fun `with room for the small one alone, CANCEL and TO THE TOP let it go`() {
		val room = KeepQueue.RESERVE + 100 * mb
		fun stopped() =
			KeepQueue().also { q ->
				q.local(listOf(7, 8), listOf(mine(7, 500 * mb), mine(8)))
				assertEquals(Decision.Wait(KeepQueue.WAIT_FULL), q.next(KeepQueue.NET_WIFI, room, now))
				assertFalse(q.local(listOf(7, 8), emptyList()).changed)
			}
		for (order in listOf(listOf(8L), listOf(8L, 7L))) {
			val q = stopped()
			assertTrue(q.local(order, emptyList()).changed)
			assertEquals(8L, (q.next(KeepQueue.NET_WIFI, room, now) as Decision.Copy).item.id)
			assertNull(q.waiting)
		}
	}

	@Test
	fun `a chapter said again for an updated extension is fetched with it, its old failures forgotten`() {
		val q = KeepQueue()
		q.local(listOf(7, 8), listOf(mine(7), mine(8)))
		repeat(4) { q.failed(q.queue.first(), KeepQueue.REASON_ERROR, now) }
		val stamps = { q.localJson(KeepQueue.NET_WIFI, null).getJSONArray("items").let { a -> (0 until a.length()).map { a.getJSONObject(it).getString("stamp") } } }
		assertEquals(listOf("one", "one"), stamps())
		q.local(listOf(7, 8), listOf(mine(7, stamp = "two")))
		assertEquals(listOf("two", "one"), stamps())
		assertEquals(listOf("local 7", "local 8"), q.order())
		assertFalse(q.queue.first().failed)
		assertEquals(0, q.queue.first().tries)
		assertEquals(2, q.batch.items)
		assertEquals(listOf("two", "one"), KeepQueue.fromJson(q.toJson()).queue.map { it.plan.fetch!!.stamp })
	}

	@Test
	fun `a fetched chapter counts against the LIMIT, and no list names it`() {
		val q = KeepQueue()
		q.limit = 4 * KeepQueue.GB
		q.local(listOf(7, 8), listOf(mine(7, 3 * KeepQueue.GB), mine(8, 2 * KeepQueue.GB)))
		val first = (q.next(KeepQueue.NET_WIFI, plenty, now) as Decision.Copy).item
		q.fetched(first, 3 * KeepQueue.GB)
		assertEquals(Decision.Wait(KeepQueue.WAIT_LIMIT), q.next(KeepQueue.NET_WIFI, plenty, now))
		assertEquals("limit", q.localJson(KeepQueue.NET_WIFI, null).getString("waiting"))
		val list = JSONObject(q.listJson(plenty, KeepQueue.NET_WIFI))
		assertEquals(3 * KeepQueue.GB, list.getLong("kept"))
		assertEquals(0, list.getJSONArray("series").length())
		assertFalse(list.toString().contains("Strip"))
		// Out of the phone's own room waits the same, with no try spent.
		q.limit = 0
		assertEquals(Decision.Wait(KeepQueue.WAIT_FULL), q.next(KeepQueue.NET_WIFI, 3 * KeepQueue.GB, now))
		assertEquals(0, q.queue.single().tries)
	}

	@Test
	fun `its tries are the queue's own, and RETRY in LOCAL touches no computer's`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(7)), null, now)
		q.local(listOf(7), listOf(mine(7)))
		for (i in q.queue.toList()) repeat(3) { q.failed(i, KeepQueue.REASON_ERROR, now) }
		assertTrue(q.queue.all { it.failed && it.tries == 3 })
		q.retryLocal(listOf(7))
		assertEquals(listOf(true, false), q.queue.map { it.failed })
	}

	@Test
	fun `an extension the engine lost waits for LOCAL with no try, and the rest go on`() {
		val q = KeepQueue()
		q.local(listOf(7, 8), listOf(mine(7), mine(8)))
		q.needsApk(q.queue.first())
		val next = (q.next(KeepQueue.NET_WIFI, plenty, now) as Decision.Copy).item
		assertEquals(8L, next.id)
		q.fetched(next, mb)
		assertEquals(Decision.Wait(KeepQueue.WAIT_LOCAL), q.next(KeepQueue.NET_WIFI, plenty, now))
		val said = q.localJson(KeepQueue.NET_WIFI, null).getJSONArray("items").getJSONObject(0)
		assertEquals("apk", said.getString("reason"))
		assertEquals(0, said.getInt("tries"))
		// Through a restart too: the engine may have it by then, but only LOCAL can say so.
		val back = KeepQueue.fromJson(q.toJson())
		assertEquals(Decision.Wait(KeepQueue.WAIT_LOCAL), back.next(KeepQueue.NET_WIFI, plenty, now))
		back.localReady()
		assertTrue(back.next(KeepQueue.NET_WIFI, plenty, now) is Decision.Copy)
	}

	@Test
	fun `a site's check nobody passed holds its whole source, with no try, until somebody is there`() {
		val q = KeepQueue()
		q.pick(zen, "ZEN", plan(item(1)), null, now)
		q.local(listOf(7, 8, 9), listOf(mine(7), mine(8), mine(9, stamp = "two")))
		q.needsCheck(q.queuedOf(KeepQueue.LOCAL, 0, 7)!!)
		// Another source's goes on, and so does a computer's.
		assertEquals(listOf("check", "check", null), listOf(7L, 8L, 9L).map { q.queuedOf(KeepQueue.LOCAL, 0, it)!!.reason })
		q.copyNext()
		q.fetched((q.next(KeepQueue.NET_WIFI, plenty, now) as Decision.Copy).item, mb)
		assertEquals(Decision.Wait(KeepQueue.WAIT_LOCAL), q.next(KeepQueue.NET_WIFI, plenty, now))
		val said = q.localJson(KeepQueue.NET_WIFI, null).getJSONArray("items").getJSONObject(0)
		assertEquals("check", said.getString("reason"))
		assertEquals("waiting", said.getString("s"))
		assertEquals(0, said.getInt("tries"))
		assertEquals(0, said.getInt("nextAt"))
		val back = KeepQueue.fromJson(q.toJson())
		assertTrue(back.checksReady())
		assertFalse("once", back.checksReady())
		assertEquals(7L, (back.next(KeepQueue.NET_WIFI, plenty, now) as Decision.Copy).item.id)
	}

	@Test
	fun `REMOVE ALL, a hidden series and a sweep leave LOCAL's alone`() {
		val q = KeepQueue()
		q.localBytes = 5 * mb
		q.pick(zen, "ZEN", plan(item(1), item(2)), null, now)
		q.local(listOf(7), listOf(mine(7)))
		q.copyNext()
		q.hidden(zen, setOf(0, 12))
		assertEquals(listOf("local 7"), q.order())
		q.pick(zen, "ZEN", plan(item(1)), null, now)
		val gone = q.remove("", null, KeepQueue.ALL)
		assertTrue(gone.queued.none { it.origin == KeepQueue.LOCAL })
		assertEquals(listOf("local 7"), q.order())
		assertEquals(5 * mb, q.keptBytes())
		// No series of LOCAL's is on record, so no computer is ever asked about one.
		assertTrue(q.series.none { it.origin == KeepQueue.LOCAL })
	}

	@Test
	fun `PAUSE is the one queue's, and holds through a restart`() {
		val q = KeepQueue()
		q.local(listOf(7), listOf(mine(7)))
		q.pause("", null)
		val back = KeepQueue.fromJson(q.toJson())
		assertEquals(Decision.Wait(KeepQueue.WAIT_PAUSED), back.next(KeepQueue.NET_WIFI, plenty, now))
		assertTrue(back.localJson(KeepQueue.NET_WIFI, null).getBoolean("paused"))
		assertEquals(0, back.unpausedWork())
	}

	/**
	 * What an app from before LOCAL's downloads does with a saved item: its own
	 * reading of `plan` (planOf: no files is no plan), passed over, and nothing of
	 * it known to the rest of what it reads.
	 */
	@Test
	fun `an older app reads the rest of a queue that holds LOCAL's, and this one reads an older app's`() {
		val q = KeepQueue()
		q.local(listOf(7), listOf(mine(7)))
		q.pick(zen, "ZEN", plan(item(1), item(2)), null, now)
		q.local(listOf(7, 8), listOf(mine(8)))
		val saved = JSONObject(q.toJson())
		val items = saved.getJSONArray("queue")
		assertEquals(4, items.length())
		for (i in 0 until items.length()) {
			val e = items.getJSONObject(i)
			// Everything an older app takes from an entry without asking is there.
			for (key in listOf("origin", "series", "plan")) assertTrue(e.has(key))
			assertEquals(e.has("local"), e.getJSONObject("plan").getJSONArray("files").length() == 0)
		}
		assertEquals(0, saved.getJSONArray("kept").length())
		assertEquals(1, saved.getJSONArray("series").length())

		// This app, both ways: whole, and from a save with none of LOCAL's in it.
		val back = KeepQueue.fromJson(q.toJson())
		assertEquals(listOf("local 7", "1", "2", "local 8"), back.order())
		assertEquals(q.toJson(), back.toJson())
		assertEquals("cGFzc3dvcmQ=", back.queue.first().plan.fetch!!.body)
		val older = KeepQueue().also { it.pick(zen, "ZEN", plan(item(1)), null, now) }.toJson()
		assertFalse(older.contains("\"local\""))
		assertEquals(listOf("1"), KeepQueue.fromJson(older).order())
	}

	@Test
	fun `a chapter with no place of its own is none, said by the page or saved`() {
		for (bad in listOf("", "a/b.cbz", "a/../b.cbz", "../b/c.cbz", "/a/b/c.cbz", "a/b/c/d.cbz", "a/b/c.zip", "a/b/.cbz", "a//c.cbz", "a\\b/c/d.cbz"))
			assertNull(bad, KeepQueue.localPlan(JSONObject().put("id", 1).put("path", bad)))
		assertNull(KeepQueue.localPlan(JSONObject().put("id", 0).put("path", "a/b/c.cbz")))
		val q = KeepQueue()
		q.local(listOf(7, 8), listOf(mine(7), mine(8)))
		val tampered = q.toJson().replace("Ch. 7.cbz", "..").replace("\\/", "/")
		assertEquals(listOf("local 8"), KeepQueue.fromJson(tampered).order())
	}
}
