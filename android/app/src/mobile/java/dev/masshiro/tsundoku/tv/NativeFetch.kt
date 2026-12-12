package dev.masshiro.tsundoku.tv

import android.util.Base64
import eu.kanade.tachiyomi.network.MemoryCookieJar
import okhttp3.Dns
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.net.InetAddress
import java.net.Proxy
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
 *
 * A repository or an OPDS server the reader typed may be on their own network,
 * so an address is not refused here, except for a request marked
 * [PUBLIC_ONLY]: a novel plugin's (web/site-fetch.js, `fetchForPlugin`), whose
 * address the plugin chose. That one goes to the internet or nowhere, every
 * redirect included ([PublicAddress]), through a client of its own: its cookies
 * are the plugins', and none of what the app's other requests were given.
 */
object NativeFetch {
	/** The mark, dropped before anything is sent. */
	private const val PUBLIC_ONLY = "x-tsundoku-public"

	/** Set by the client, or meaningless once OkHttp has decoded the body. */
	private val dropped = setOf("host", "content-length", "connection", "accept-encoding", PUBLIC_ONLY)
	private val droppedAnswer = setOf("content-length", "content-encoding", "transfer-encoding")

	/** The most of a marked request's answer that is read: web/site-fetch.js' PLUGIN_ANSWER_BYTES. */
	private const val PLUGIN_ANSWER_BYTES = 32L * 1024 * 1024

	private val client by lazy {
		OkHttpClient.Builder()
			.cookieJar(MemoryCookieJar())
			.connectTimeout(30, TimeUnit.SECONDS)
			.readTimeout(60, TimeUnit.SECONDS)
			.callTimeout(3, TimeUnit.MINUTES)
			.build()
	}

	private val publicClient by lazy { publicClient { InetAddress.getAllByName(it).toList() } }

	/**
	 * The client for marked requests: it connects to the very addresses
	 * [PublicAddress.resolve] looked at, so a name can't answer one thing to a
	 * check and another to the connection. OkHttp asks its Dns about names only,
	 * never about a host written as an address, so those are
	 * [PublicAddress.check]'s. No proxy, since a proxy would be the one
	 * resolving the name.
	 */
	internal fun publicClient(lookup: (String) -> List<InetAddress>): OkHttpClient =
		OkHttpClient.Builder()
			.cookieJar(MemoryCookieJar())
			.dns(
				object : Dns {
					override fun lookup(hostname: String) = PublicAddress.resolve(hostname, lookup)
				}
			)
			.proxy(Proxy.NO_PROXY)
			.followRedirects(false)
			.followSslRedirects(false)
			.callTimeout(30, TimeUnit.SECONDS)
			.build()

	/** [request] and its redirects, each hop checked before it is sent. */
	internal fun sendPublic(request: Request, with: OkHttpClient): Response =
		PublicAddress.follow(
			request,
			address = { it.url.scheme to it.url.host },
			send = { with.newCall(it).execute() },
			redirect = ::redirected
		)

	/** The request a redirect asks for, as a browser would make it; null for an answer to keep. */
	private fun redirected(request: Request, response: Response): Request? {
		if (response.code !in setOf(301, 302, 303, 307, 308)) return null
		val to: HttpUrl = response.header("Location")?.let(request.url::resolve) ?: return null
		response.close()
		val next = request.newBuilder().url(to)
		if ((response.code == 303 && request.method != "HEAD") || (response.code < 303 && request.method == "POST"))
			next.method("GET", null).removeHeader("Content-Type")
		// What was said to one host is not the next one's to hear.
		if (to.host != request.url.host) next.removeHeader("Authorization").removeHeader("Cookie")
		return next.build()
	}

	private fun bytesOf(response: Response, public: Boolean): ByteArray {
		if (public && response.body.source().request(PLUGIN_ANSWER_BYTES + 1))
			throw NotPublicException("refused: more than ${PLUGIN_ANSWER_BYTES / 1024 / 1024} MB")
		return response.body.bytes()
	}

	fun answer(head: String, body: String): String =
		try {
			val lines = head.split('\n')
			val method = lines.getOrElse(0) { "GET" }
			val url = lines.getOrElse(1) { "" }
			val headers = Headers.Builder()
			var public = false
			for (line in lines.drop(2)) {
				val colon = line.indexOf(':')
				if (colon <= 0) continue
				val name = line.substring(0, colon).trim()
				if (name.lowercase() == PUBLIC_ONLY) public = true
				if (name.lowercase() !in dropped) headers.add(name, line.substring(colon + 1).trim())
			}
			val built = headers.build()
			val requestBody =
				if (body.isEmpty() && (method == "GET" || method == "HEAD")) null
				else Base64.decode(body, Base64.DEFAULT).toRequestBody(built["Content-Type"]?.toMediaTypeOrNull())
			val request = Request.Builder().url(url).headers(built).method(method, requestBody).build()
			(if (public) sendPublic(request, publicClient) else client.newCall(request).execute()).use { response ->
				val bytes = bytesOf(response, public)
				val out = response.headers.filter { (k, _) -> k.lowercase() !in droppedAnswer }.toMutableList()
				// As the fetcher's relay does: where a redirect moved the request.
				if (response.request.url.toString() != url) out += "X-Tsundoku-Final-Url" to response.request.url.toString()
				"${response.code}\n" + out.joinToString("\n") { (k, v) -> "$k: $v" } + "\n\n" +
					Base64.encodeToString(bytes, Base64.NO_WRAP)
			}
		} catch (e: NotPublicException) {
			// Its words as they are: web/site-fetch.js tells a refusal by them.
			"ERR ${e.message}"
		} catch (e: Exception) {
			"ERR ${e.javaClass.simpleName}: ${e.message}"
		}
}
