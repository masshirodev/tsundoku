package dev.masshiro.tsundoku.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * What a pure rule cannot see of the WebView a site's check runs in: that
 * nothing of the app's is put in it. A JVM test has no WebView, so this reads
 * the source, as ListenerWiringTest does; the emulator's check page says what
 * it found in itself (doc/ANDROID.md, "Device checks").
 */
class CheckWebViewTest {
	private val mobile = File("src/mobile/java/dev/masshiro/tsundoku/tv")

	/** A file's code, its comments left out: they name what is not done. */
	private fun code(name: String) =
		mobile.resolve(name).readText().replace(Regex("/\\*.*?\\*/", RegexOption.DOT_MATCHES_ALL), "").replace(Regex("//.*"), "")

	private val making = code("CheckWebView.kt")
	private val page = code("CheckPage.kt")

	@Test
	fun `a check's page is given no bridge, by a listener or an interface`() {
		for (file in listOf(making, page))
			for (word in listOf("addJavascriptInterface", "addWebMessageListener", "addDocumentStartJavaScript", "postWebMessage", "createWebMessageChannel", "evaluateJavascript", "tsundokuNative", "TsundokuTV"))
				assertFalse(word, file.contains(word))
	}

	@Test
	fun `it is made in one place, on a profile of its own before anything else is asked of it`() {
		assertEquals(1, Regex("\\bWebView\\(").findAll(making.replace("fun checkWebView(", "")).count())
		assertEquals(0, Regex("[^k]WebView\\(").findAll(page).count())
		assertEquals(1, Regex("checkWebView\\(").findAll(page).count())
		val made = making.indexOf("val web = WebView(context)")
		val profile = making.indexOf("WebViewCompat.setProfile(web, PROFILE)")
		assertTrue(made in 0 until profile)
		assertTrue(profile < making.indexOf("web.settings"))
		assertTrue(profile < making.indexOf("web.webViewClient"))
	}

	@Test
	fun `it has no files, no windows, no place, and every way out is asked of the rules`() {
		for (line in listOf(
			"allowFileAccess = false", "allowContentAccess = false", "setGeolocationEnabled(false)",
			"javaScriptCanOpenWindowsAutomatically = false", "setSupportMultipleWindows(true)", "setAcceptThirdPartyCookies(web, false)"
		)) assertTrue(line, making.contains(line))
		for (hole in listOf("onCreateWindow", "onPermissionRequest", "onShowFileChooser", "setDownloadListener", "onReceivedSslError", "onReceivedHttpAuthRequest"))
			assertFalse("$hole is refused by not being answered", making.contains(hole))
		fun body(of: String) = making.substring(making.indexOf(of)).substringBefore("\n\n")
		assertTrue(body("override fun shouldInterceptRequest(view").contains("rules.refusesRequest("))
		assertTrue(body("override fun shouldOverrideUrlLoading(").contains("rules.refuses("))
		assertTrue(body("override fun onPageStarted(").contains("rules.refuses("))
	}

	@Test
	fun `nobody else's page may frame THIS PHONE's library`() {
		assertTrue(code("LocalSite.kt").contains("headers[\"X-Frame-Options\"] = \"SAMEORIGIN\""))
	}

	@Test
	fun `the engine's own pair that passes every check through is left out`() {
		val build = File("build.gradle.kts").readText()
		val android = build.substring(build.indexOf("from(engineDir.resolve(\"android/src/main/kotlin\")) {"))
		for (name in listOf("eu/kanade/tachiyomi/network/NetworkHelper.kt", "eu/kanade/tachiyomi/network/interceptor/CloudflareInterceptor.kt")) {
			assertTrue(name, android.contains("\"$name\""))
			assertTrue(name, File("src/mobile/java/$name").isFile)
		}
	}
}
