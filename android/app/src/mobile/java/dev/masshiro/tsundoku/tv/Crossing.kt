package dev.masshiro.tsundoku.tv

import java.io.Closeable
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream

/**
 * How a call crosses between the app's process and the engine's
 * (doc/ANDROID-EDITION.md, "Trust"): texts over a socket pair, each with its
 * length in bytes before it, in UTF-8. Android's binder has about 1 MB for all
 * of a process's calls, and an extension's APK or a slice of video is more.
 *
 * A process that ends closes its end, so a read that stops before the length
 * it was promised is a call cut short ([IOException]), and never a wait. No
 * Android here, so CrossingTest runs all of it.
 */
object Crossing {
	/** Longer than any text an Android app can hold: a length past it is a broken one. */
	const val LONGEST = 256 * 1024 * 1024

	private const val PIECE = 32 * 1024

	/** Writes [text] in pieces, so that it is held once. */
	fun write(to: OutputStream, text: String) {
		val length = utf8Length(text)
		if (length > LONGEST) throw IOException("a text of $length bytes is too long to send")
		val out = DataOutputStream(to)
		out.writeInt(length.toInt())
		var at = 0
		while (at < text.length) {
			var end = minOf(at + PIECE, text.length)
			// A character of two halves is one character only when they go together.
			if (end < text.length && text[end - 1].isHighSurrogate() && text[end].isLowSurrogate()) end--
			out.write(text.substring(at, end).toByteArray(Charsets.UTF_8))
			at = end
		}
		out.flush()
	}

	/** Reads what [write] wrote. The length is judged before any memory is taken for it. */
	fun read(from: InputStream): String {
		val input = DataInputStream(from)
		val length = input.readInt()
		if (length < 0 || length > LONGEST) throw IOException("not a text's length: $length")
		val bytes =
			try {
				ByteArray(length)
			} catch (e: OutOfMemoryError) {
				throw IOException("no memory for a text of $length bytes", e)
			}
		input.readFully(bytes)
		return String(bytes, Charsets.UTF_8)
	}

	/** How many bytes [text] is in UTF-8, half a character counted as the `?` it is written as. */
	fun utf8Length(text: String): Long {
		var n = 0L
		var i = 0
		while (i < text.length) {
			val c = text[i]
			when {
				c.code < 0x80 -> n++
				c.code < 0x800 -> n += 2
				c.isHighSurrogate() && i + 1 < text.length && text[i + 1].isLowSurrogate() -> {
					n += 4
					i++
				}
				c.isSurrogate() -> n++
				else -> n += 3
			}
			i++
		}
		return n
	}
}

/**
 * The calls somebody is waiting on, so that they can stop waiting: an
 * interrupt doesn't end a read of a socket, and closing its far end does.
 * Once closed, every later one is refused too.
 */
class OpenCalls : Closeable {
	private val open = HashSet<Closeable>()
	private var closed = false

	/** Runs [call], which [line] carries. [line] is hung up if this is closed meanwhile. */
	fun <T> during(line: Closeable, call: () -> T): T {
		synchronized(open) {
			if (closed) throw IOException("nobody waits for this call")
			open += line
		}
		try {
			return call()
		} finally {
			synchronized(open) { open -= line }
		}
	}

	/** Under the lock, so a line whose call has ended is never closed by this one too. */
	override fun close() {
		synchronized(open) {
			closed = true
			for (line in open) runCatching { line.close() }
		}
	}
}

/**
 * The engine's side of a hang-up ([OpenCalls] is the app's): the calls being
 * served, each with the thread serving it and a way to see that whoever asked
 * has gone. A thread of its own asks each, every [periodMs], and interrupts the
 * thread of one whose caller has gone, so the call ends at its next step instead
 * of running on to its end for nobody. An interrupt wakes a wait, a sleep or a
 * future at once; a read of a site that is blocked still ends only at its
 * client's own time limit.
 *
 * A call's thread is a pool's, and takes the next call once this one ends: a
 * call is marked ended and interrupted under one lock, so the next one on the
 * same thread is never interrupted for it. No Android here ([gone] is passed
 * in), so CrossingTest runs all of it.
 */
class HungUpWatch(private val periodMs: Long) : Closeable {
	private class Served(val thread: Thread, val gone: () -> Boolean) {
		var told = false
	}

	private val served = HashSet<Served>()

	@Volatile private var closed = false

	private val looker =
		Thread(
			Runnable {
				while (!closed) {
					try {
						Thread.sleep(periodMs)
					} catch (_: InterruptedException) {
						break
					}
					look()
				}
			},
			NAME
		).apply {
			isDaemon = true
			start()
		}

	/**
	 * Runs [call] on this thread, which is interrupted if [gone] says so before
	 * it ends. Begin it once the call's own words are read: before that, a caller
	 * that has gone is already a read cut short.
	 */
	fun <T> during(gone: () -> Boolean, call: () -> T): T {
		val one = Served(Thread.currentThread(), gone)
		synchronized(served) { served += one }
		try {
			return call()
		} finally {
			synchronized(served) {
				served -= one
				// An interrupt meant for this call, not yet seen, must not reach the next.
				Thread.interrupted()
			}
		}
	}

	private fun look() {
		val now = synchronized(served) { served.filter { !it.told } }
		for (one in now) {
			// Asked outside the lock: a poll of a socket is quick, but not free.
			if (!runCatching { one.gone() }.getOrDefault(false)) continue
			synchronized(served) {
				if (one in served) {
					one.told = true
					one.thread.interrupt()
				}
			}
		}
	}

	/** Stops looking, and waits for the thread that looked. */
	override fun close() {
		closed = true
		looker.interrupt()
		looker.join()
	}

	companion object {
		const val NAME = "tsundoku-hung-up-calls"
	}
}
