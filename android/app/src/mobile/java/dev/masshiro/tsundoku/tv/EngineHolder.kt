package dev.masshiro.tsundoku.tv

import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean

/** The engine never had the call, so another may be asked it. */
class NeverSent(cause: Throwable? = null) : IOException("the engine never had the call", cause)

/**
 * The one engine's process the app is connected to, or none (doc/ANDROID-EDITION.md,
 * "Trust"). The first call, a start ahead of one and the first call after the
 * process ended are one path: whoever finds no connection makes it, and the
 * rest wait for that one.
 *
 * [L] is what a connection gives; [bind] asks Android for one and answers
 * whether it will be made, [unbind] lets it go. No Android here, so
 * EngineHolderTest runs all of it.
 */
class EngineHolder<L : Any>(
	private val waitMs: Long,
	private val bind: (Attempt<L>) -> Boolean,
	private val unbind: (Attempt<L>) -> Unit
) {
	/**
	 * One connection, made or being made. Each has an object of its own, so a
	 * late word about an old one changes nothing for the one after it.
	 */
	class Attempt<L : Any> internal constructor(private val holder: EngineHolder<L>) {
		internal val line = CompletableFuture<L?>()
		internal val began = System.nanoTime()
		internal val gone = AtomicBoolean(false)

		/** What [bind] got from Android, for [unbind] to give back. */
		@Volatile var handle: Any? = null

		/** The process is there, and this reaches it. */
		fun connected(to: L) {
			line.complete(to)
		}

		/** It was refused, or the process ended, or Android gave the connection up. */
		fun ended() = holder.forget(this)
	}

	private var one: Attempt<L>? = null

	/**
	 * [send]s a call to the engine, once there is one, and answers it or an `ERR`
	 * the callers read as an engine that is down. Off the main thread, where
	 * Android says the connection is made.
	 *
	 * A call the engine never had ([NeverSent], or no connection) goes to the
	 * next engine, once. One that was handed over is never sent again: a source
	 * may have been asked to sign in, or a setting written.
	 */
	fun call(send: (L) -> String): String {
		repeat(2) {
			val attempt = current()
			val line =
				try {
					attempt.line.get(waitMs - (System.nanoTime() - attempt.began) / 1_000_000, TimeUnit.MILLISECONDS)
				} catch (_: TimeoutException) {
					// For all who wait on it: a second wait as long is not a better answer.
					attempt.line.completeExceptionally(TimeoutException())
					forget(attempt)
					return LATE
				} catch (_: ExecutionException) {
					return LATE
				} catch (_: InterruptedException) {
					return LEFT
				}
			if (line != null)
				try {
					return send(line)
				} catch (_: NeverSent) {
					// Its process had gone before anything said so.
				} catch (_: IOException) {
					return STOPPED
				}
			forget(attempt)
		}
		return ABSENT
	}

	private fun current(): Attempt<L> {
		val made =
			synchronized(this) {
				one?.let { return it }
				Attempt(this).also { one = it }
			}
		val asked = runCatching { bind(made) }.getOrDefault(false)
		if (!asked) made.ended()
		// Ended while it was being asked for, before there was anything to let go.
		else if (made.gone.get()) unbind(made)
		return made
	}

	private fun forget(attempt: Attempt<L>) {
		synchronized(this) { if (one === attempt) one = null }
		attempt.line.complete(null)
		// Left bound, Android would start the service again by itself, later and later.
		if (attempt.gone.compareAndSet(false, true)) unbind(attempt)
	}

	companion object {
		const val STOPPED = "ERR the engine stopped"
		const val ABSENT = "ERR the engine did not start"
		const val LATE = "ERR the engine did not start in time"
		const val LEFT = "ERR nobody waits for this call"
	}
}
