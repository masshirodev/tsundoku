package dev.masshiro.tsundoku.tv

/**
 * The way out for a file from a paired computer's page inside the app
 * (doc/ANDROID.md, "Saving a file"): SAVE THIS LIBRARY, SAVE A REPORT, any
 * `download` link. The app's WebView saves no download, and LOCAL's
 * `tsundokuNative` is LOCAL's alone, so a computer's page gets a door of its
 * own, [NAME], answering the six save calls and nothing else, with the same
 * [LibrarySaver] and the same plain-text protocol (LocalHost.kt).
 *
 * Its listener's origin rule is every origin (`"*"`): the paired computers
 * change while the app runs, and a listener's rule is fixed when it is added
 * (BridgeMessages says the same of the pairing bridge). So the guard is here,
 * asked once per message, with the list read at that message.
 *
 * What a known server's page can do through it: write into the app's cache, one
 * save at a time ([SavePieces]' `out`), open Android's own "save to" sheet,
 * where only the person decides where anything goes, and read the phone's model
 * and the free bytes where the cache is (`save-about`). Nothing else.
 *
 * Pure, so SaveDoorTest holds the rule.
 */
object SaveDoor {
	/** The object a computer's page finds (src/lib/components/library-file/out.ts). */
	const val NAME = "tsundokuSave"

	/**
	 * The word the app adds to its user agent once the door is in, so a server
	 * offers SAVE (src/lib/server/library-file/view.ts, `saverOf`): an app
	 * without the door gets a row with nothing to press, not a press that does
	 * nothing. A word of its own after the app's token, so `TsundokuApp/<version>`
	 * still reads the same (catalog.ts, `appVersion`).
	 */
	const val AGENT_WORD = "TsundokuSave/1"

	/** The calls it answers: LibrarySaver's, every one. */
	val OPS = setOf("save-about", "save-begin", "save-piece", "save-done", "save-sheet", "save-drop")

	/**
	 * Whether a message for [op] from a frame of [sourceOrigin] may reach the
	 * saver. Only a main frame (a third-party frame inside a known page reaches
	 * nothing); only an origin exactly (scheme, host, port: a server's http twin
	 * or another port is another origin), one of [computers]' as they are now,
	 * compared as [Address.originOf] makes them; never [local]'s, which keeps
	 * `tsundokuNative`; and only one of [OPS].
	 */
	fun lets(op: String, sourceOrigin: String?, isMainFrame: Boolean, local: String?, computers: () -> List<String>): Boolean {
		if (!isMainFrame) return false
		if (op !in OPS) return false
		val at = exactOrigin(sourceOrigin) ?: return false
		if (local != null && at == Address.originOf(local)) return false
		return computers().any { Address.originOf(it) == at }
	}

	/**
	 * [at] as an origin, when it is one and nothing more: http or https, a host,
	 * no user, path, query or fragment. An opaque origin (`null`, a sandboxed
	 * frame's or a `data:` page's) is none; Address.originOf alone would read
	 * `null` as a host.
	 */
	private fun exactOrigin(at: String?): String? {
		val raw = at?.trim()?.takeIf { it.isNotEmpty() } ?: return null
		val url = runCatching { java.net.URI(raw) }.getOrNull() ?: return null
		val scheme = url.scheme?.lowercase() ?: return null
		if (scheme != "http" && scheme != "https") return null
		if (url.host.isNullOrEmpty() || url.rawUserInfo != null) return null
		if (!url.rawPath.isNullOrEmpty() || url.rawQuery != null || url.rawFragment != null) return null
		return Address.originOf(raw)
	}
}
