package dev.masshiro.tsundoku.tv

import android.webkit.CookieManager
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * The network half of KEEP ON PHONE: a series' plan, the hidden question, and
 * one item's files, streamed to disk, never held in memory (an episode is
 * gigabytes). Every request carries the WebView's cookie for its computer,
 * the paired one, so the computer answers the app as it answers its pages.
 */
class KeepCopier(private val cookies: (String) -> String? = ::webViewCookie) {
	private val client by lazy {
		OkHttpClient.Builder()
			.connectTimeout(15, TimeUnit.SECONDS)
			.readTimeout(60, TimeUnit.SECONDS)
			.build()
	}

	/** The sweep's client: each computer has a few seconds, so one that is away never holds the rest. */
	private val quick by lazy { client.newBuilder().callTimeout(SWEEP_S, TimeUnit.SECONDS).build() }

	private fun request(origin: String, path: String): Request.Builder {
		val b = Request.Builder().url(origin + path)
		cookies(origin)?.takeIf { it.isNotEmpty() }?.let { b.header("Cookie", it) }
		return b
	}

	/** What a plan read found. */
	sealed class PlanAnswer {
		data class Got(val plan: KeepQueue.SeriesPlan) : PlanAnswer()

		/** A 404: hidden, gone, or nothing to keep. */
		data object Missing : PlanAnswer()

		/** No answer at all, or one that is not a plan. */
		data object Away : PlanAnswer()
	}

	fun plan(origin: String, series: Long, sweep: Boolean = false): PlanAnswer =
		try {
			(if (sweep) quick else client).newCall(request(origin, "/api/keep/series/$series").build()).execute().use { r ->
				when {
					r.code == 404 -> PlanAnswer.Missing
					!r.isSuccessful -> PlanAnswer.Away
					else -> KeepQueue.parsePlan(r.body.string())?.let { PlanAnswer.Got(it) } ?: PlanAnswer.Away
				}
			}
		} catch (_: IOException) {
			PlanAnswer.Away
		}

	/** Which of [series] [origin] now hides; null when it did not answer. */
	fun hidden(origin: String, series: Collection<Long>): Set<Long>? =
		try {
			val body = JSONObject().put("series", JSONArray(series.toList())).toString()
			val req = request(origin, "/api/keep/hidden").post(body.toRequestBody("application/json".toMediaType())).build()
			quick.newCall(req).execute().use { r ->
				if (!r.isSuccessful) return null
				val a = JSONObject(r.body.string()).getJSONArray("series")
				(0 until a.length()).map { a.getLong(it) }.toSet()
			}
		} catch (_: Exception) {
			null
		}

	/** What one item's copy came to. */
	sealed class Copy {
		data class Done(val bytes: Long) : Copy()

		/** The manifest answers another version: THE FILE CHANGED, copied again from a fresh plan. */
		data object Changed : Copy()

		data class Failed(val reason: String) : Copy()

		/** Removed or paused while it copied: nothing is said, and nothing is kept. */
		data object Cancelled : Copy()
	}

	/**
	 * Copy [plan]'s files from [origin] into [into] (a `.part` folder the
	 * caller renames once this is [Copy.Done]). Each file is synced to the disk
	 * before it is closed, and the item's record last, so a power cut never
	 * leaves a record that says kept beside files that are empty. [progress]
	 * hears the bytes so far; [cancelled] is asked between chunks.
	 */
	fun copy(
		origin: String,
		plan: KeepQueue.Plan,
		into: File,
		progress: (Long) -> Unit,
		cancelled: () -> Boolean
	): Copy {
		into.deleteRecursively()
		if (!into.mkdirs()) return Copy.Failed(KeepQueue.REASON_ERROR)
		var total = 0L
		for (f in plan.files) {
			if (cancelled()) return Copy.Cancelled
			val out = File(into, f.name)
			try {
				client.newCall(request(origin, f.url).build()).execute().use { r ->
					if (r.code == 404) return Copy.Failed(KeepQueue.REASON_GONE)
					if (!r.isSuccessful) return Copy.Failed(if (r.code >= 500) KeepQueue.REASON_OFFLINE else KeepQueue.REASON_ERROR)
					r.body.byteStream().use { input ->
						out.outputStream().use { output ->
							val buf = ByteArray(BUFFER)
							while (true) {
								if (cancelled()) return Copy.Cancelled
								val n = input.read(buf)
								if (n < 0) break
								output.write(buf, 0, n)
								total += n
								progress(total)
							}
							output.fd.sync()
						}
					}
				}
			} catch (_: IOException) {
				return Copy.Failed(KeepQueue.REASON_OFFLINE)
			}
			if (f.name == MANIFEST && plan.version.isNotEmpty()) {
				val said = runCatching { JSONObject(out.readText()).optString("version") }.getOrDefault("")
				if (said.isNotEmpty() && said != plan.version) return Copy.Changed
			}
		}
		val record =
			JSONObject()
				.put("version", plan.version)
				.put("bytes", total)
				.put("label", plan.label)
				.put("read", plan.read)
				.put("entries", JSONArray(plan.entries))
				.put("files", JSONObject().also { o -> plan.files.forEach { o.put(it.url, it.name) } })
		// Written last on purpose: it is what says "kept" (PhoneKeeper's reconcile).
		try {
			FileOutputStream(File(into, KeepQueue.ITEM_RECORD)).use { out ->
				out.write(record.toString().toByteArray())
				out.fd.sync()
			}
		} catch (_: IOException) {
			return Copy.Failed(KeepQueue.REASON_ERROR)
		}
		return Copy.Done(total)
	}

	companion object {
		const val MANIFEST = "manifest.json"
		private const val BUFFER = 64 * 1024
		const val SWEEP_S = 4L
	}
}

/** The paired cookie, as the WebView keeps it for [origin]. */
private fun webViewCookie(origin: String): String? = runCatching { CookieManager.getInstance().getCookie(origin) }.getOrNull()
