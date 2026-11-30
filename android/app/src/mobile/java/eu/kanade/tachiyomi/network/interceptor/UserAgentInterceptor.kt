package eu.kanade.tachiyomi.network.interceptor

import okhttp3.Interceptor
import okhttp3.Response

/**
 * Spike (c1190): Mihon's rule, not the desktop engine's. An extension's own
 * User-Agent stands, and a request with none gets the default (the
 * WebView's). The engine's puts the client's over the extension's, since
 * tsundoku sends one with every call; a source that checks its own
 * (MangaDex) then answers 403. Extensions look this class up by name in the
 * client they are given, so it keeps the name.
 */
class UserAgentInterceptor(private val defaultUserAgentProvider: () -> String) : Interceptor {
	override fun intercept(chain: Interceptor.Chain): Response {
		val request = chain.request()
		if (!request.header("User-Agent").isNullOrBlank()) return chain.proceed(request)
		return chain.proceed(request.newBuilder().header("User-Agent", defaultUserAgentProvider()).build())
	}
}
