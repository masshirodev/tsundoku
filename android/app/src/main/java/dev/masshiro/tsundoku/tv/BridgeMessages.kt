package dev.masshiro.tsundoku.tv

import org.json.JSONArray
import org.json.JSONObject

/**
 * The bridge as messages: what `window.TsundokuTV` is on a WebView with
 * `WebViewFeature.WEB_MESSAGE_LISTENER` (doc/ANDROID.md, "The bridge and its
 * guard"). `MainActivity` registers one listener, named [PairingBridge.NAME]
 * for every origin (`"*"`), and hands each message here with what the
 * WebView says of its sender: the frame's **origin** (`sourceOrigin`: scheme,
 * host and port, never a URL) and whether it is the **main frame**. This
 * decides what happens to it, one message at a time, so a server paired or
 * forgotten after launch counts from its next message (origin rules are fixed
 * when a listener is added; the list is not).
 *
 * The rule, in order:
 *
 * 1. **A sub-frame is refused every method**, the open ones (`open`,
 *    `welcome`, `form`, `defaultPort`, `surface`, `keyboard`, `edge`)
 *    included, and answered nothing. This is what a JavaScript interface could
 *    never do: say which frame called. A third-party frame inside a known
 *    server's page, claiming any origin it likes, reaches nothing.
 * 2. A main frame's call goes to [PairingBridge.answer], whose table says
 *    whether it is guarded; a guarded one is trusted only when
 *    [BridgeGuard.allowsMessage] trusts the frame's origin (the app's own
 *    page, or a known server's), asked once per message. Refused, it answers
 *    what it answers on the interface (`[]` for `servers`, `""` for the
 *    reads, `appUpdate` and `forgetServer`, nothing for a write). `open` and
 *    `welcome` are not guarded, so a page FORGET has just made unknown still
 *    leaves for the next server or the first screen.
 *
 * A message is the JSON string `{"id": n, "method": "servers", "args": []}`
 * (`src/lib/app/bridge.ts` and the asset page's copy write it). One with a
 * numeric id is answered `{"id": n, "value": "…"}` (a string, or null for a
 * call with no value or a method this app does not have); one without an id
 * is answered nothing. What the app says later goes to the frame's
 * [PairingBridge.Caller]: `{"kind": "probe", "origin", "ok"}` and
 * `{"kind": "update", "state"}` ([probeMessage], [updateMessage]). A message
 * that is not such an object is dropped.
 *
 * Pure but for org.json, so BridgeMessagesTest drives it with a real
 * [PairingBridge] over an in-memory store.
 */
class BridgeMessages(private val bridge: PairingBridge) {
	/**
	 * The reply to post back through the sending frame's `JavaScriptReplyProxy`,
	 * or null for none. [caller] is that frame, for a probe's answer and the
	 * updater's changes.
	 */
	fun answer(
		message: String?,
		sourceOrigin: String?,
		isMainFrame: Boolean,
		caller: PairingBridge.Caller
	): String? {
		if (!isMainFrame) return null
		val m = runCatching { JSONObject(message ?: return null) }.getOrNull() ?: return null
		val id = if (m.opt("id") is Number) m.getLong("id") else null
		val call = PairingBridge.Call.of(m.opt("method") as? String)
		// A later answer goes back through the frame with this message's id.
		val frame =
			object : PairingBridge.Caller by caller {
				override fun answered(value: String?) {
					if (id != null) caller.post(reply(id, value))
				}
			}
		val value =
			call?.let {
				bridge.answer(it, argsOf(m.optJSONArray("args")), { bridge.trustsMessage(sourceOrigin, isMainFrame) }, frame)
			}
		if (value == PairingBridge.LATER) return null
		return id?.let { reply(it, value) }
	}

	private fun argsOf(a: JSONArray?): PairingBridge.Args {
		if (a == null) return PairingBridge.Args.NONE
		return PairingBridge.Args((0 until a.length()).map { i -> a.opt(i).takeUnless { it == JSONObject.NULL } })
	}

	companion object {
		fun reply(id: Long, value: String?): String =
			JSONObject().put("id", id).put("value", value ?: JSONObject.NULL).toString()

		fun probeMessage(origin: String, ok: Boolean): String =
			JSONObject().put("kind", "probe").put("origin", origin).put("ok", ok).toString()

		/** [stateJson] is Updater.State.toJson's object, sent as an object. */
		fun updateMessage(stateJson: String): String =
			JSONObject().put("kind", "update").put("state", JSONObject(stateJson)).toString()
	}
}
