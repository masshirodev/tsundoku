package eu.kanade.tachiyomi.network.interceptor

import dev.masshiro.tsundoku.tv.SiteCheck
import dev.masshiro.tsundoku.tv.SourceChecks
import okhttp3.Interceptor
import okhttp3.Response
import java.io.IOException

/**
 * The phone app's own, in place of the engine's Android target's, which passes
 * every request through (app/build.gradle.kts leaves that one out). Extensions
 * look for an interceptor of this name in the client they are given, so the
 * name and the package are theirs.
 *
 * A site that answers with its browser check is opened in a WebView
 * ([SourceChecks]), and the request sent again once it has passed. A check after
 * that is the site's answer: it is never asked a third time.
 */
class CloudflareInterceptor : Interceptor {
	override fun intercept(chain: Interceptor.Chain): Response {
		val request = chain.request()
		val sentAt = SourceChecks.now()
		val response = chain.proceed(request)
		if (!SiteCheck.isCheck(response.code, response.header("Server"))) return response

		// Where the redirects led, under the name this request went out by: a
		// clearance holds for that host and that User-Agent alone.
		val asked = response.request
		val passed = SourceChecks.pass(asked.url, asked.header("User-Agent").orEmpty(), sentAt) { chain.call().isCanceled() }
		if (chain.call().isCanceled()) {
			response.close()
			throw IOException("Canceled")
		}
		if (!passed) return response
		response.close()
		val again = chain.proceed(request)
		if (SiteCheck.isCheck(again.code, again.header("Server"))) SourceChecks.refused(asked.url.host)
		return again
	}
}
