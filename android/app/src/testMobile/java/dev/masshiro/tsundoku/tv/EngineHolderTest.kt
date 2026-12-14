package dev.masshiro.tsundoku.tv

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The engine's process ending and starting again, over a made-up Android: it
 * connects on a thread of its own, as the real one does on its main thread, or
 * when the case says so.
 */
class EngineHolderTest {
	private class Engine(val number: Int) {
		@Volatile var dead = false
	}

	private val threads = Executors.newCachedThreadPool()
	private val attempts = CopyOnWriteArrayList<EngineHolder.Attempt<Engine>>()
	private val unbound = CopyOnWriteArrayList<EngineHolder.Attempt<Engine>>()

	/** What Android does when asked for a connection, the n-th time, from 0. */
	@Volatile private var onBind: (Int, EngineHolder.Attempt<Engine>) -> Boolean = { n, it ->
		threads.execute { it.connected(Engine(n)) }
		true
	}

	private fun holder(waitMs: Long = 5_000) =
		EngineHolder<Engine>(waitMs, {
			attempts += it
			onBind(attempts.size - 1, it)
		}, { unbound += it })

	/** As a transaction is: refused by a process that has gone. */
	private fun ask(engine: Engine): String = if (engine.dead) throw NeverSent() else "200 by ${engine.number}"

	@After
	fun over() {
		threads.shutdownNow()
	}

	@Test
	fun `the first call starts the engine, the next has the same one, and after its end the next starts another`() {
		val holder = holder()
		assertEquals("200 by 0", holder.call(::ask))
		assertEquals("200 by 0", holder.call(::ask))
		attempts[0].ended()
		assertEquals("200 by 1", holder.call(::ask))
		assertEquals(2, attempts.size)
		assertEquals("let go, so Android doesn't start it again by itself", listOf(attempts[0]), unbound)
	}

	@Test
	fun `twenty calls at once start one engine`() {
		onBind = { n, it ->
			threads.execute {
				Thread.sleep(50)
				it.connected(Engine(n))
			}
			true
		}
		val holder = holder()
		val calls = (1..20).map { threads.submit<String> { holder.call(::ask) } }
		for (c in calls) assertEquals("200 by 0", c.get(5, TimeUnit.SECONDS))
		assertEquals(1, attempts.size)
	}

	@Test
	fun `a call the engine had when it ended is answered, and never sent again`() {
		val holder = holder()
		val sent = AtomicInteger()
		assertEquals(
			EngineHolder.STOPPED,
			holder.call {
				sent.incrementAndGet()
				attempts[0].ended()
				throw IOException("cut short")
			}
		)
		assertEquals(1, sent.get())
		assertEquals("the next has a new engine", "200 by 1", holder.call(::ask))
	}

	@Test
	fun `a call the engine never had goes to the next one, once`() {
		val holder = holder()
		var first: Engine? = null
		holder.call {
			first = it
			ask(it)
		}
		// Its process has gone, and Android hasn't said so yet.
		first!!.dead = true
		assertEquals("200 by 1", holder.call(::ask))
		val sent = AtomicInteger()
		assertEquals(
			EngineHolder.ABSENT,
			holder.call {
				sent.incrementAndGet()
				throw NeverSent()
			}
		)
		assertEquals(2, sent.get())
	}

	@Test
	fun `a late word about an old engine changes nothing for the new one`() {
		val holder = holder()
		holder.call(::ask)
		attempts[0].ended()
		holder.call(::ask)
		attempts[0].ended()
		attempts[0].connected(Engine(99))
		assertEquals("200 by 1", holder.call(::ask))
		assertEquals(2, attempts.size)
		assertEquals("and lets go of nothing twice", listOf(attempts[0]), unbound)
	}

	@Test
	fun `refused, or thrown at, is an answer, with the next call asking again`() {
		val holder = holder()
		onBind = { _, _ -> false }
		assertEquals(EngineHolder.ABSENT, holder.call(::ask))
		onBind = { _, _ -> throw SecurityException("not allowed") }
		assertEquals(EngineHolder.ABSENT, holder.call(::ask))
		assertEquals(4, attempts.size)
		assertEquals(4, unbound.toSet().size)
		onBind = { n, it ->
			it.connected(Engine(n))
			true
		}
		assertEquals("200 by 4", holder.call(::ask))
	}

	@Test
	fun `an engine that ends as it starts is asked for twice a call, not for ever`() {
		onBind = { _, it ->
			threads.execute { it.ended() }
			true
		}
		assertEquals(EngineHolder.ABSENT, holder().call(::ask))
		assertEquals(2, attempts.size)
	}

	@Test
	fun `one that never answers ends everybody's wait together, and the next call asks again`() {
		onBind = { _, _ -> true }
		val holder = holder(waitMs = 1_000)
		val began = System.nanoTime()
		val calls = (1..5).map { threads.submit<String> { holder.call(::ask) } }
		for (c in calls) assertEquals(EngineHolder.LATE, c.get(20, TimeUnit.SECONDS))
		assertTrue("one wait, not one each", (System.nanoTime() - began) / 1_000_000 < 4_000)
		assertEquals(listOf(attempts[0]), unbound)
		onBind = { n, it ->
			it.connected(Engine(n))
			true
		}
		assertEquals("200 by 1", holder.call(::ask))
	}

	@Test
	fun `one that ended while it was asked for is let go once it is there to let go`() {
		onBind = { n, it ->
			if (n == 0) it.ended() else it.connected(Engine(n))
			true
		}
		assertEquals("200 by 1", holder().call(::ask))
		assertEquals("before Android had it, and after", listOf(attempts[0], attempts[0]), unbound)
	}

	@Test
	fun `somebody who stops waiting is answered, and the engine comes for the rest`() {
		val go = CountDownLatch(1)
		onBind = { n, it ->
			threads.execute {
				go.await()
				it.connected(Engine(n))
			}
			true
		}
		val holder = holder()
		val said = CopyOnWriteArrayList<String>()
		val leaves = Thread { said += holder.call(::ask) }
		leaves.start()
		while (attempts.isEmpty()) Thread.sleep(5)
		val stays = threads.submit<String> { holder.call(::ask) }
		leaves.interrupt()
		leaves.join(5_000)
		assertEquals(listOf(EngineHolder.LEFT), said)
		go.countDown()
		assertEquals("200 by 0", stays.get(5, TimeUnit.SECONDS))
	}
}
