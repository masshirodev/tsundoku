package dev.masshiro.tsundoku.tv

import android.util.Base64
import eu.kanade.tachiyomi.network.MemoryCookieJar
import okhttp3.Headers
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/**
 * Spike (c1190, doc/ANDROID-EDITION.md): the app's own HTTP client standing
 * in for the web edition's fetcher extension. The server's site requests
 * (a repository's index, an extension's APK, a catalogue's API) come here in
 * the web edition's text frame (web/engine-frame.js) and go out as ordinary
 * requests, free of the browser's cross-site rules, as the fetcher's do.
 *
 *   request:  head = "METHOD\nURL\nName: value\n...", body = base64 or ""
 *   answer:   "STATUS\nName: value\n...\n\nBASE64", or "ERR <message>"
 */
object NativeFetch {
	/** Set by the client, or meaningless once OkHttp has decoded the body. */
	private val dropped = setOf("host", "content-length", "connection", "accept-encoding")
	private val droppedAnswer = setOf("content-length", "content-encoding", "transfer-encoding")

	private val client by lazy {
		OkHttpClient.Builder()
			.cookieJar(MemoryCookieJar())
			.connectTimeout(30, TimeUnit.SECONDS)
			.readTimeout(60, TimeUnit.SECONDS)
			.callTimeout(3, TimeUnit.MINUTES)
			.build()
	}

	fun answer(head: String, body: String): String =
		try {
			val lines = head.split('\n')
			val method = lines.getOrElse(0) { "GET" }
			val url = lines.getOrElse(1) { "" }
			val headers = Headers.Builder()
			for (line in lines.drop(2)) {
				val colon = line.indexOf(':')
				if (colon <= 0) continue
				val name = line.substring(0, colon).trim()
				if (name.lowercase() !in dropped) headers.add(name, line.substring(colon + 1).trim())
			}
			val built = headers.build()
			val requestBody =
				if (body.isEmpty() && (method == "GET" || method == "HEAD")) null
				else Base64.decode(body, Base64.DEFAULT).toRequestBody(built["Content-Type"]?.toMediaTypeOrNull())
			val request = Request.Builder().url(url).headers(built).method(method, requestBody).build()
			client.newCall(request).execute().use { response ->
				val bytes = response.body.bytes()
				val out = response.headers.filter { (k, _) -> k.lowercase() !in droppedAnswer }.toMutableList()
				// As the fetcher's relay does: where a redirect moved the request.
				if (response.request.url.toString() != url) out += "X-Tsundoku-Final-Url" to response.request.url.toString()
				"${response.code}\n" + out.joinToString("\n") { (k, v) -> "$k: $v" } + "\n\n" +
					Base64.encodeToString(bytes, Base64.NO_WRAP)
			}
		} catch (e: Exception) {
			"ERR ${e.javaClass.simpleName}: ${e.message}"
		}
}
