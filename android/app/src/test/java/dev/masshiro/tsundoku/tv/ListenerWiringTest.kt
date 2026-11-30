package dev.masshiro.tsundoku.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * What a pure rule cannot see: that `MainActivity` puts `window.TsundokuTV` on
 * the message listener, and decides every message by [BridgeMessages]. A JVM
 * test cannot run the WebView, so these read the source, as GivenTest and
 * LeaveWindowTest do; the owner's TV check (doc/ANDROID.md, "Device checks")
 * is what shows it runs.
 */
class ListenerWiringTest {
	private val activity = File("src/main/java/dev/masshiro/tsundoku/tv/MainActivity.kt").readText()

	/** The body of `fun name(`, up to the next member at the class's indent. */
	private fun body(name: String): String {
		val start = activity.indexOf("fun $name(")
		assertTrue("MainActivity has no $name", start >= 0)
		val end = Regex("\n\t(?:private |override |fun |/\\*\\*|inner |companion )").find(activity, start + 1)?.range?.first ?: activity.length
		return activity.substring(start, end)
	}

	@Test
	fun `one listener, named TsundokuTV, for every origin, each message through the dispatch`() {
		assertEquals(1, Regex("WebViewCompat\\.addWebMessageListener\\(").findAll(activity).count())
		val listen = body("listen")
		assertTrue(listen.contains("WebViewCompat.addWebMessageListener(webView, PairingBridge.NAME, setOf(\"*\"))"))
		assertTrue(listen.contains("BridgeMessages(bridge)"))
		// The frame's origin and whether it is the main frame, never the page's URL.
		assertTrue(listen.contains("messages.answer(message.data, sourceOrigin.toString(), isMainFrame, caller)"))
		assertFalse(listen.contains("webView.url"))
		// The reply goes back through the frame that sent it.
		assertTrue(listen.contains("replyProxy::postMessage"))
	}

	@Test
	fun `the JavaScript interface is added only where the WebView has no listener`() {
		assertEquals(1, Regex("addJavascriptInterface\\(").findAll(activity).count())
		val listen = body("listen")
		val check = listen.indexOf("if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {")
		val fallback = listen.indexOf("webView.addJavascriptInterface(bridge, PairingBridge.NAME)")
		val closes = listen.indexOf("return\n", fallback)
		val listener = listen.indexOf("WebViewCompat.addWebMessageListener(")
		assertTrue(check >= 0 && fallback > check && closes > fallback && listener > closes)
		// And the fallback says so in the log.
		assertTrue(listen.substring(check, fallback).contains("Log.w(BRIDGE_LOG"))
	}

	@Test
	fun `the bridge is in place before the first page loads`() {
		val create = body("onCreate")
		val listen = create.indexOf("listen()")
		assertTrue(listen >= 0)
		for (load in listOf("loadAsset(", "takeGiven(", "open(remembered)", "showLost(remembered)")) {
			val at = create.indexOf(load)
			assertTrue("$load in onCreate", at >= 0)
			assertTrue("$load before listen()", at > listen)
		}
		assertTrue(create.indexOf("bridge = PairingBridge(") < listen)
	}

	@Test
	fun `on the listener nothing is evaluated into the top page for the updater or a probe`() {
		// The two places that evaluate them are the interface's, behind its guard.
		val evaluations = Regex("evaluateJavascript\\(\\s*\"window\\.tsundoku(AppUpdate|Probe)").findAll(activity).toList()
		assertEquals(2, evaluations.size)
		val tell = body("tellUpdate")
		assertTrue(tell.indexOf("if (listening) {") < tell.indexOf("updateFollower?.update(state)"))
		assertTrue(tell.indexOf("return\n") < tell.indexOf("evaluateJavascript"))
		assertTrue(tell.indexOf("if (!trustsTopPage()) return") < tell.indexOf("evaluateJavascript"))
		val probe = body("postProbe")
		assertTrue(probe.indexOf("if (listening || !trustsTopPage()) return@runOnUiThread") < probe.indexOf("evaluateJavascript"))
		// The updater's own callback goes through tellUpdate, not straight into the page.
		assertTrue(body("onCreate").contains("runOnUiThread { tellUpdate(state) }"))
	}

	@Test
	fun `a probe's answer and the updater's changes go back through the frame's proxy`() {
		val caller = activity.substring(activity.indexOf("private inner class MessageCaller("))
		assertTrue(caller.contains("proxy.postMessage(said)"))
		assertTrue(caller.contains("BridgeMessages.probeMessage(origin, ok)"))
		assertTrue(caller.contains("updateFollower = this"))
		assertTrue(caller.contains("proxy.postMessage(BridgeMessages.updateMessage(state.toJson()))"))
	}

	@Test
	fun `the code screen's keyboard is asked as a message, or of the old interface`() {
		val js = Regex("CODE_FOCUS_JS =\\s*\"(.*)\"").find(activity)!!.groupValues[1]
		assertTrue(js.contains("b.postMessage('{\\\"method\\\":\\\"keyboard\\\",\\\"args\\\":[]}')"))
		assertTrue(js.contains("else if(b.keyboard)b.keyboard()"))
	}

	@Test
	fun `the asset page speaks the transport, and reads its form from the user agent`() {
		val page = File("src/main/assets/pair/index.html").readText()
		val headStart = page.indexOf("<script>")
		val head = page.substring(headStart, page.indexOf("</script>", headStart))
		assertTrue(headStart < page.indexOf("</head>"))
		// The form before the first paint: never an awaited bridge answer.
		assertFalse(head.contains("window.TsundokuTV"))
		assertFalse(head.contains(".form("))
		assertTrue(head.contains("/TsundokuApp\\//i.test(navigator.userAgent)"))
		assertTrue(page.contains("typeof b.postMessage === 'function'"))
		assertTrue(page.contains("JSON.stringify({ id, method, args })"))
		// The same bound as the page client's (src/lib/app/bridge.ts).
		assertTrue(page.contains("const CALL_TIMEOUT_MS = 10000;"))
		val client = File("../../src/lib/app/bridge.ts").readText()
		assertTrue(client.contains("export const CALL_TIMEOUT_MS = 10_000;"))
	}
}
