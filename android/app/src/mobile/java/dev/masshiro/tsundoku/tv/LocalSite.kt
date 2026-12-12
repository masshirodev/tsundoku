package dev.masshiro.tsundoku.tv

import android.content.res.AssetManager
import android.net.Uri
import android.webkit.WebResourceResponse
import java.io.FileNotFoundException

/**
 * Spike (doc/ANDROID-EDITION.md): the web edition's build, served from the
 * APK's assets at an https origin of the app's own, the way web/serve.js
 * serves build-web/ on a computer. A service worker and OPFS need a secure
 * origin; `.invalid` can never resolve, so a request this misses fails
 * rather than reaching a real host.
 */
object LocalSite {
	const val HOST = "local.tsundoku.invalid"
	const val ORIGIN = "https://$HOST"

	private val types = mapOf(
		"html" to "text/html",
		"js" to "text/javascript",
		"css" to "text/css",
		"json" to "application/json",
		"wasm" to "application/wasm",
		"svg" to "image/svg+xml",
		"png" to "image/png",
		"woff2" to "font/woff2",
		"webmanifest" to "application/manifest+json",
		"jar" to "application/java-archive"
	)

	fun typeOf(path: String): String =
		types[path.substringAfterLast('.', "").lowercase()] ?: "application/octet-stream"

	/** The asset a path names, or null for one that leaves the build. */
	fun assetFor(path: String): String? {
		val parts = path.split('/').filter { it.isNotEmpty() }
		if (parts.any { it == ".." || it == "." }) return null
		return if (parts.isEmpty()) "web/index.html" else "web/" + parts.joinToString("/")
	}

	fun respond(assets: AssetManager, url: Uri): WebResourceResponse? {
		if (url.scheme != "https" || url.host != HOST) return null
		val wanted = assetFor(url.path ?: "/")
		val (name, stream) = open(assets, wanted) ?: open(assets, "web/index.html")!!
		val headers = mutableMapOf("Cache-Control" to "no-cache")
		// LOCAL frames its own pages (a plugin's) and nobody else does: a site's
		// check is a stranger's page in the same app.
		if (name.endsWith(".html")) headers["X-Frame-Options"] = "SAMEORIGIN"
		return WebResourceResponse(typeOf(name), null, 200, "OK", headers, stream)
	}

	private fun open(assets: AssetManager, name: String?) =
		name?.let {
			try {
				it to assets.open(it)
			} catch (_: FileNotFoundException) {
				null
			}
		}
}
