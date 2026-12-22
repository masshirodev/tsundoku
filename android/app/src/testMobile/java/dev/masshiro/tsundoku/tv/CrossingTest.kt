package dev.masshiro.tsundoku.tv

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.util.Random
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/** How a call crosses to the engine's process. Over byte arrays: the socket pair is the emulator's to try. */
class CrossingTest {
	private fun written(vararg texts: String) = ByteArrayOutputStream().also { out -> texts.forEach { Crossing.write(out, it) } }.toByteArray()

	private fun crossed(text: String): String = Crossing.read(ByteArrayInputStream(written(text)))

	@Test
	fun `what goes in comes out, empty, one letter, or 3 MB`() {
		val apk = "QUFB".repeat(750_000)
		for (text in listOf("", "a", "GET\n/capabilities\n", apk)) assertEquals(text, crossed(text))
	}

	@Test
	fun `a head with a title in Japanese, an accent and a picture character is the same head`() {
		val head = "POST\nhttp://engine.tsundoku.invalid/dalvik?q=灯台の夜\nx-title: Café 🏮\n"
		assertEquals(head, crossed(head))
		// Each place a piece can end, between the two halves of a character too.
		for (before in 0..3) {
			val long = "a".repeat(before) + "🏮é灯".repeat(40_000)
			assertEquals(long, crossed(long))
		}
	}

	@Test
	fun `the length said is the length written, for any text`() {
		val random = Random(54)
		val letters = listOf('a', 'é', '灯', '\uD83C', '\uDFEE', '\u0000', '߿', 'ࠀ', '￿')
		repeat(300) {
			val text = String(CharArray(random.nextInt(40)) { letters[random.nextInt(letters.size)] })
			val bytes = text.toByteArray(Charsets.UTF_8)
			assertEquals(bytes.size.toLong(), Crossing.utf8Length(text))
			assertEquals(String(bytes, Charsets.UTF_8), crossed(text))
		}
	}

	@Test
	fun `one after another, each is its own`() {
		val input = ByteArrayInputStream(written("head\n", "", "body"))
		assertEquals(listOf("head\n", "", "body"), List(3) { Crossing.read(input) })
	}

	@Test
	fun `cut short anywhere is an end, and never a text`() {
		val whole = written("héad", "body")
		for (cut in whole.indices) {
			val input = ByteArrayInputStream(whole, 0, cut)
			assertThrows("cut at $cut", EOFException::class.java) {
				Crossing.read(input)
				Crossing.read(input)
			}
		}
	}

	/** Hands out a length and then nothing: anything read after a refused one is a mistake. */
	private class Length(n: Int) : InputStream() {
		private val bytes = ByteBuffer.allocate(4).putInt(n).array()
		private var at = 0

		override fun read(): Int = if (at < 4) bytes[at++].toInt() and 0xff else error("read past the length")
	}

	@Test
	fun `a length that can't be is refused before anything is taken for it`() {
		for (n in listOf(-1, Int.MIN_VALUE, Int.MAX_VALUE, Crossing.LONGEST + 1))
			assertEquals("not a text's length: $n", assertThrows(IOException::class.java) { Crossing.read(Length(n)) }.message)
	}

	@Test
	fun `a text goes out in pieces, not copied whole`() {
		var most = 0
		val out =
			object : OutputStream() {
				override fun write(b: Int) = Unit

				override fun write(b: ByteArray, off: Int, len: Int) {
					most = maxOf(most, len)
				}
			}
		Crossing.write(out, "é".repeat(1_000_000))
		assertTrue("$most", most in 1..100_000)
	}

	@Test
	fun `a side that has gone is an error to whoever writes to it`() {
		val gone =
			object : OutputStream() {
				override fun write(b: Int) = throw IOException("Broken pipe")
			}
		assertThrows(IOException::class.java) { Crossing.write(gone, "a") }
	}

	// ---- who waits ----------------------------------------------------------------------------

	@Test
	fun `closing ends the calls being waited on, refuses the ones after, and leaves one that ended alone`() {
		val calls = OpenCalls()
		var ended = 0
		assertEquals("answer", calls.during(Closeable { ended++ }) { "answer" })
		val hung = CountDownLatch(1)
		val waiting = CountDownLatch(1)
		val waits =
			thread {
				calls.during(Closeable { hung.countDown() }) {
					waiting.countDown()
					hung.await()
				}
			}
		assertTrue(waiting.await(5, TimeUnit.SECONDS))
		calls.close()
		waits.join(5_000)
		assertFalse(waits.isAlive)
		assertEquals(0, ended)
		assertThrows(IOException::class.java) { calls.during(Closeable {}) { error("asked after the end") } }
	}
	// ---- the engine's side of a hang-up (HungUpWatch) -----------------------------------------

	private val watches = mutableListOf<HungUpWatch>()

	private fun watch(periodMs: Long = 20) = HungUpWatch(periodMs).also { watches += it }

	@After
	fun stopWatching() {
		watches.forEach { it.close() }
	}

	@Test
	fun `a call whose caller hangs up is interrupted, and its wait ends at once`() {
		val watch = watch()
		val gone = AtomicBoolean(false)
		val waiting = CountDownLatch(1)
		var ended: String? = null
		val call =
			thread {
				ended =
					try {
						watch.during({ gone.get() }) {
							waiting.countDown()
							// A site that never answers: only an interrupt ends this before its time.
							CountDownLatch(1).await(30, TimeUnit.SECONDS)
							"answered"
						}
					} catch (_: InterruptedException) {
						"interrupted"
					}
			}
		assertTrue(waiting.await(5, TimeUnit.SECONDS))
		Thread.sleep(100)
		val began = System.nanoTime()
		gone.set(true)
		call.join(10_000)
		val tookMs = (System.nanoTime() - began) / 1_000_000
		assertEquals("interrupted", ended)
		assertTrue("ended in $tookMs ms", tookMs < 2_000)
	}

	@Test
	fun `a call whose caller stays is never interrupted`() {
		val watch = watch()
		val asked = AtomicInteger()
		val said =
			watch.during({
				asked.incrementAndGet()
				false
			}) {
				Thread.sleep(300)
				Thread.currentThread().isInterrupted
			}
		assertFalse(said)
		assertTrue("it was asked meanwhile, ${asked.get()} times", asked.get() >= 3)
	}

	@Test
	fun `a thread that served a call whose caller had gone is never interrupted in its next`() {
		val watch = watch(periodMs = 1)
		val one = Executors.newSingleThreadExecutor()
		try {
			repeat(30) {
				val ended = AtomicBoolean(false)
				// Gone as the call ends, and said slowly: by the time the watcher would
				// interrupt, the call has ended and the thread has the next one.
				val gone = {
					val said = ended.get()
					if (said) Thread.sleep(5)
					said
				}
				one.submit<Unit> {
					watch.during(gone) {
						ended.set(true)
						try {
							Thread.sleep(2)
						} catch (_: InterruptedException) {
							// Its caller had gone: an interrupt here is this call's own.
						}
					}
				}.get(5, TimeUnit.SECONDS)
				val next =
					one.submit<String> {
						try {
							watch.during({ false }) {
								Thread.sleep(20)
								"slept"
							}
						} catch (_: InterruptedException) {
							"interrupted for another call"
						}
					}
				assertEquals("call $it", "slept", next.get(5, TimeUnit.SECONDS))
			}
		} finally {
			one.shutdownNow()
		}
	}

	@Test
	fun `an interrupt meant for a call that ended is not left for what its thread does next`() {
		val watch = watch(periodMs = 1)
		val gone = AtomicBoolean(false)
		val left =
			watch.during({ gone.get() }) {
				gone.set(true)
				// Ends whether or not it was told, as a call that had its answer already does.
				val until = System.nanoTime() + 200_000_000
				while (System.nanoTime() < until && !Thread.currentThread().isInterrupted) Thread.yield()
				Thread.currentThread().isInterrupted
			}
		assertTrue("the watcher did interrupt it", left)
		assertFalse("and its thread is clear after", Thread.currentThread().isInterrupted)
	}

	@Test
	fun `closing the watcher leaves no thread behind`() {
		val watch = HungUpWatch(20)
		assertTrue(lookers().isNotEmpty())
		watch.close()
		assertTrue(lookers().isEmpty())
	}

	private fun lookers() = Thread.getAllStackTraces().keys.filter { it.name == HungUpWatch.NAME && it.isAlive }
}
