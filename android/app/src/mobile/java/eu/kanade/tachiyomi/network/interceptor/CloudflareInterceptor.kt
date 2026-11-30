package eu.kanade.tachiyomi.network.interceptor

import okhttp3.Interceptor
import okhttp3.Response

/**
 * Spike (c1190): extensions look for an interceptor of this name in the
 * client they are given ("CloudflareInterceptor must be present in default
 * client") before they build their own. On Android, Mihon's opens a
 * challenged page in a WebView and takes its cookies; that is not part of
 * the spike, so this one passes every request through.
 */
class CloudflareInterceptor : Interceptor {
	override fun intercept(chain: Interceptor.Chain): Response = chain.proceed(chain.request())
}
