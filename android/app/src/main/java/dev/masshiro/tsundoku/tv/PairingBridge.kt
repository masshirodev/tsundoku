package dev.masshiro.tsundoku.tv

import android.content.Context
import android.webkit.JavascriptInterface
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * What the app's own pages cannot do themselves (doc/TV.md, "Pairing"):
 * the TV's own address (for the prefix, and the not-answering screen's third
 * reason), a probe of a candidate address, and the servers this TV has paired
 * with (doc/ANDROID.md, "Servers").
 *
 * Every page the WebView loads can reach it as `window.TsundokuTV`, the
 * computer's library included: that is how MORE › SERVERS, drawn by the web
 * app, reads the list and switches. It arrives one of two ways
 * (doc/ANDROID.md, "The bridge and its guard"):
 *
 * - **Messages** ([BridgeMessages], on a WebView with
 *   `WebViewFeature.WEB_MESSAGE_LISTENER`): each call is a message that says
 *   which frame sent it, and [BridgeMessages] refuses every sub-frame before
 *   anything here runs, then asks [BridgeGuard.allowsMessage] of the frame's
 *   own origin.
 * - **The JavaScript interface** (the `@JavascriptInterface` methods below,
 *   kept for a WebView without the listener): a call cannot say which frame
 *   made it, so the trust is the WebView's top-level URL ([trusted]).
 *
 * Both go through [answer], the one place each call is carried out, with the
 * trust decided by the way it came in. So every call that writes, probes,
 * opens one of the app's screens that writes, or reads anything of the
 * user's asks for that decision and does nothing otherwise. A refused read
 * answers what a TV that knows nothing would ("[]", ""), never an exception,
 * so a page of ours that is refused (none should be) draws as an unpaired TV.
 * Every method, and whether it is guarded ([Call] is this table in code; a
 * sub-frame is refused every method on the listener):
 *
 * | Method           | Does                                   | Guarded |
 * | ---------------- | -------------------------------------- | ------- |
 * | `tvAddress`      | reads the TV's IPv4                    | yes: "" |
 * | `prefix`         | reads it, as the address prefix        | yes: "" |
 * | `defaultPort`    | reads a constant                       | no      |
 * | `remembered`     | reads the server in use                | yes: "" |
 * | `servers`        | reads the list (`'local'`: and LOCAL)  | yes: [] |
 * | `remember`       | writes: adds a server                  | yes     |
 * | `forget`         | writes: forgets every server, cookies  | yes     |
 * | `forgetServer`   | writes: forgets one, and its cookies   | yes: "" |
 * | `move`           | writes: an entry takes a new origin    | yes     |
 * | `rename`         | writes: the TV's name for a server     | yes     |
 * | `named`          | writes: the server's own name          | yes     |
 * | `holds`          | writes: what LOCAL holds, from LOCAL   | yes     |
 * | `probe`          | asks any address on the network        | yes     |
 * | `addServer`      | opens ADD A SERVER, which writes       | yes     |
 * | `renameServer`   | opens RENAME, which writes             | yes     |
 * | `open`           | opens a known server's library         | no      |
 * | `welcome`        | opens the first screen                 | no      |
 * | `form`           | reads which app this is                | no      |
 * | `network`        | reads home / data / none               | yes: "" |
 * | `surface`        | paints the camera band                 | no      |
 * | `keyboard`       | raises the phone's keyboard            | no      |
 * | `edge`           | draws the page under the camera        | no      |
 * | `appUpdate`      | reads the app's update state           | yes: "" |
 * | `appCheck`       | asks the release host                  | yes     |
 * | `appDownload`    | downloads and installs a release       | yes     |
 * | `appInstall`     | installs the downloaded release        | yes     |
 *
 * `open` and `welcome` stay open on purpose: FORGET of the server in use calls
 * one of them from the page of the server it has just forgotten (MoreSheet's
 * `forget`), which is no longer known. Neither writes, and neither goes
 * anywhere but a server the TV knows or the app's own first screen. `surface`
 * stays open too: it writes nothing but a colour into the camera band, and
 * a colour that is not a solid one is refused (Insets.parseColor). `form`
 * and `defaultPort` stay open as well: the user agent already says which
 * app this is (`TsundokuTV/` or `TsundokuApp/`), and the port is a constant
 * in the source. Open means open to a main frame: on the listener a
 * sub-frame reaches none of them.
 *
 * `appUpdate` and `appCheck` are guarded by the owner's decision on c549
 * (2026-11-05, option (a): what the device knows is its user's, so its reads
 * are guarded). `appUpdate` refused answers "", which the page reads as an app
 * with no updater; `appCheck` refused does nothing, which also keeps an
 * unknown page from making the app ask the release host again and again
 * (`Updater.check` refuses only while a check is in flight).
 *
 * The bridge is `TsundokuTV` on the phone and tablet app as well: the
 * name is the contract the web app reads, not a claim about the screen.
 *
 * On the interface, calls arrive on the page's JavaScript thread; on the
 * listener, on the UI thread. Either way probes run on their own threads and
 * their answers go back to the page that asked ([Caller.probed]), and
 * whatever loads a page is posted to the activity's UI thread.
 */
class PairingBridge(
	private val host: Host,
	private val servers: Servers,
	private val io: ExecutorService = Executors.newFixedThreadPool(PROBES),
	private val form: Form = Form.TV,
	/** Every up interface's IPv4, by name; PairingBridgeTest hands its own. */
	private val interfaces: () -> List<Pair<String, String>> = ::upInterfaces,
	/** Whether a candidate answers; a test hands its own, with no network. */
	private val check: (String) -> Boolean = Probe::check
) {
	/** What the bridge needs of the activity: an interface, so PairingBridgeTest can stand in. */
	interface Host {
		/** The WebView's top-level URL, read on the UI thread; null when it cannot be read. */
		fun topUrl(): String?

		fun onUi(block: () -> Unit)

		fun serversChanged()

		fun clearCookies(origin: String)

		fun openServer(origin: String)

		fun showAsset(hash: String)

		/** A probe's answer for the JavaScript interface: `window.tsundokuProbe` in a trusted top page. */
		fun postProbe(origin: String, ok: Boolean)

		/** The device's free bytes, for LOCAL's SPACE; -1 where it cannot say (a test, the TV). */
		fun freeBytes(): Long = -1

		/** The camera band takes the page's colour; a TV has none to paint. */
		fun paintSurface(color: Int) {}

		/** The phone's keyboard, for the field the page has focused; a TV never. */
		fun showKeyboard() {}

		/** The page drawn edge to edge, under the camera, or padded again. */
		fun setEdge(on: Boolean) {}

		/** The app's own updater; none in a test, or before the activity made one. */
		fun updater(): AppUpdates? = null
	}

	/** What the bridge asks of the updater (Updater.kt); an interface so a test can stand in. */
	interface AppUpdates {
		/** The state as the page draws it (Updater.State.toJson). */
		fun stateJson(): String

		fun check()

		fun download()

		fun install()
	}

	/**
	 * The page a call came from, for what the app says to it afterwards: a
	 * probe's answer, and the updater's changes once it has read them. The
	 * listener's is that frame's `JavaScriptReplyProxy`; the interface's is
	 * [Host.postProbe] and the activity's own push.
	 */
	interface Caller {
		fun probed(origin: String, ok: Boolean)

		/** This page read `appUpdate`, and hears its changes from now on. */
		fun followUpdates() {}
	}

	/**
	 * Every call, by the name a page sends, whether it is guarded, and what a
	 * refused one answers (null: nothing, it is a write). The KDoc table above,
	 * as the code reads it: [answer] asks this, and nothing else decides.
	 */
	enum class Call(val wire: String, val guarded: Boolean, val refused: String? = null) {
		TV_ADDRESS("tvAddress", true, NOTHING),
		PREFIX("prefix", true, NOTHING),
		DEFAULT_PORT("defaultPort", false),
		REMEMBERED("remembered", true, NOTHING),
		SERVERS("servers", true, NO_SERVERS),
		REMEMBER("remember", true),
		FORGET("forget", true),
		FORGET_SERVER("forgetServer", true, NOTHING),
		MOVE("move", true),
		RENAME("rename", true),
		NAMED("named", true),
		HOLDS("holds", true),
		PROBE("probe", true),
		ADD_SERVER("addServer", true),
		RENAME_SERVER("renameServer", true),
		OPEN("open", false),
		WELCOME("welcome", false),
		FORM("form", false),
		NETWORK("network", true, NOTHING),
		SURFACE("surface", false),
		KEYBOARD("keyboard", false),
		EDGE("edge", false),
		APP_UPDATE("appUpdate", true, NOTHING),
		APP_CHECK("appCheck", true),
		APP_DOWNLOAD("appDownload", true),
		APP_INSTALL("appInstall", true);

		companion object {
			/** By the name a page sent, or null for a name that is none of these. */
			fun of(wire: String?): Call? = entries.firstOrNull { it.wire == wire }
		}
	}

	/** A call's arguments, as a page sent them: read by position, a missing one as "" or false. */
	class Args(private val values: List<Any?>) {
		fun string(i: Int): String = (values.getOrNull(i) as? String).orEmpty()

		fun bool(i: Int): Boolean = values.getOrNull(i) == true

		companion object {
			val NONE = Args(emptyList())

			fun of(vararg values: Any?) = Args(values.toList())
		}
	}

	companion object {
		const val NAME = "TsundokuTV"

		/**
		 * tsundoku's own port (`scripts/serve.ts`, and the launcher's default):
		 * the address is written out with it, so only the last number is typed.
		 * A friend who changed PORT uses TYPE THE WHOLE ADDRESS.
		 */
		const val DEFAULT_PORT = 42143

		/**
		 * SERVERS probes every row as it opens, and each probe can take its
		 * whole six seconds: one thread per row a panel can show at once, so
		 * the answers come back as they land rather than one after another.
		 */
		private const val PROBES = 4

		/** A refused read: what a TV that knows nothing would say. */
		const val NOTHING = ""

		/** A refused list: Servers.toJson of no servers. */
		const val NO_SERVERS = "[]"

		/** `servers`' and `forgetServer`'s argument asking for LOCAL in the list. */
		const val WITH_LOCAL = "local"
	}

	/** The interface's trust: whether the WebView's top-level page is the app's own or a known server's. */
	private fun trusted(): Boolean = BridgeGuard.allows(host.topUrl()) { servers.find(it) != null }

	/**
	 * The listener's trust, for one message: a main frame of the app's own
	 * page or of a server this TV knows, by the frame's own origin
	 * ([BridgeGuard.allowsMessage]). [BridgeMessages] asks it.
	 */
	fun trustsMessage(sourceOrigin: String?, isMainFrame: Boolean): Boolean =
		BridgeGuard.allowsMessage(sourceOrigin, isMainFrame) { servers.find(it) != null }

	/** The interface's caller: probe answers into the top page, through the activity. */
	private val interfaceCaller =
		object : Caller {
			override fun probed(origin: String, ok: Boolean) = host.postProbe(origin, ok)
		}

	/**
	 * Carry out [call]: the one place every call is done, whichever way it
	 * came in. [trusted] is asked only for a guarded call, and once; refused,
	 * the call answers [Call.refused] and does nothing. The answer is the
	 * page's value as a string, or null for a call that has none.
	 *
	 * An explicit `when`, never reflection: a release build runs R8, which
	 * keeps only the `@JavascriptInterface` members by name.
	 */
	fun answer(call: Call, args: Args, trusted: () -> Boolean, caller: Caller): String? {
		if (call.guarded && !trusted()) return call.refused
		return when (call) {
			Call.TV_ADDRESS -> ownIpv4() ?: NOTHING
			Call.PREFIX -> Address.prefixOf(ownIpv4()) ?: NOTHING
			Call.DEFAULT_PORT -> DEFAULT_PORT.toString()
			Call.REMEMBERED -> servers.lastUsed()?.origin.orEmpty()
			Call.SERVERS -> listFor(args.string(0))
			Call.REMEMBER -> {
				val clean = Address.originOf(args.string(0))
				if (clean != null && servers.add(clean)) host.serversChanged()
				null
			}
			Call.FORGET -> {
				// Asked once: the page's own server is forgotten along the way, and a
				// second ask from its page would refuse every server after it.
				for (s in servers.all()) forgetOne(s.origin)
				null
			}
			Call.FORGET_SERVER -> {
				forgetOne(args.string(0))
				// In the shape the page reads its list in, so a page that asked
				// with LOCAL is answered with LOCAL still there.
				listFor(args.string(1))
			}
			Call.MOVE -> {
				if (servers.move(args.string(0), args.string(1))) host.serversChanged()
				null
			}
			Call.RENAME -> {
				if (servers.rename(args.string(0), args.string(1))) host.serversChanged()
				null
			}
			Call.NAMED -> {
				nameServer(args.string(0), args.string(1))
				null
			}
			Call.HOLDS -> {
				// Only LOCAL's own counts: a computer's page saying them is ignored.
				if (servers.isLocal(args.string(0))) {
					val series = args.string(1).toLongOrNull() ?: -1
					val bytes = args.string(2).toLongOrNull() ?: -1
					if (servers.held(series, bytes)) host.serversChanged()
				}
				null
			}
			Call.PROBE -> {
				val clean = Address.originOf(args.string(0))
				if (clean != null) io.execute { caller.probed(clean, check(clean)) }
				null
			}
			Call.ADD_SERVER -> {
				host.onUi { host.showAsset("#add") }
				null
			}
			Call.RENAME_SERVER -> {
				val clean = servers.find(args.string(0))?.origin
				if (clean != null) host.onUi { host.showAsset("#rename=" + android.net.Uri.encode(clean)) }
				null
			}
			Call.OPEN -> {
				val clean = servers.find(args.string(0))?.origin
				if (clean != null) host.onUi { host.openServer(clean) }
				null
			}
			Call.WELCOME -> {
				host.onUi { host.showAsset("") }
				null
			}
			Call.FORM -> form.id
			Call.NETWORK -> Network.state(found()).id
			Call.SURFACE -> {
				val color = Insets.parseColor(args.string(0))
				if (color != null) host.onUi { host.paintSurface(color) }
				null
			}
			Call.KEYBOARD -> {
				if (form.raisesKeyboard) host.onUi { host.showKeyboard() }
				null
			}
			Call.EDGE -> {
				val on = args.bool(0)
				if (form.padsInsets) host.onUi { host.setEdge(on) }
				null
			}
			Call.APP_UPDATE -> {
				caller.followUpdates()
				host.updater()?.stateJson().orEmpty()
			}
			Call.APP_CHECK -> {
				host.updater()?.check()
				null
			}
			Call.APP_DOWNLOAD -> {
				host.updater()?.download()
				null
			}
			Call.APP_INSTALL -> {
				host.onUi { host.updater()?.install() }
				null
			}
		}
	}

	/**
	 * The list a page asked for: with LOCAL when it said `'local'` (and this is
	 * the phone and tablet app), else the computers alone, as every page read
	 * it before LOCAL ([Servers.toJson] says why).
	 */
	private fun listFor(which: String): String {
		val withLocal = which == WITH_LOCAL && servers.local != null
		return servers.toJson(withLocal, if (withLocal) host.freeBytes() else -1)
	}

	/** The interface's way in: [answer], trusted by the top-level URL. */
	private fun viaInterface(call: Call, args: Args = Args.NONE): String? =
		answer(call, args, ::trusted, interfaceCaller)

	// ---- The JavaScript interface: kept for a WebView without the listener ----
	// Each is [answer] by name and nothing more, so the table above is the
	// only place a call is decided. R8 keeps these by their annotation.

	/**
	 * "tv" or "mobile": the pairing page lays itself out by it, since a
	 * width alone can't tell a TV pinned at 960 from a tablet.
	 */
	@JavascriptInterface
	fun form(): String = viaInterface(Call.FORM).orEmpty()

	/** "home", "data" (a phone on mobile data) or "none": the not-answering screen's third reason. */
	@JavascriptInterface
	fun network(): String = viaInterface(Call.NETWORK).orEmpty()

	/** The page's own background, as rgb() or a hex: the camera band's colour. */
	@JavascriptInterface
	fun surface(css: String) {
		viaInterface(Call.SURFACE, Args.of(css))
	}

	/**
	 * Raise the keyboard for the field the page has just focused:
	 * the WebView does not, for focus given by a script on arrival (the address
	 * screen, the code screen).
	 * Nothing on a TV (Form.raisesKeyboard). Unguarded: it shows a keyboard and
	 * writes nothing.
	 */
	@JavascriptInterface
	fun keyboard() {
		viaInterface(Call.KEYBOARD)
	}

	/**
	 * The page drawn edge to edge, under the camera, or padded again:
	 * the reader's manga and manhwa pages ask for it while they are open. The
	 * page keeps its own bars out of the band from `--app-inset-*`. Nothing on
	 * a TV. Unguarded: it moves padding and writes nothing.
	 */
	@JavascriptInterface
	fun edge(on: Boolean) {
		viaInterface(Call.EDGE, Args.of(on))
	}

	/**
	 * The app's update, as the page draws it (Updater.State.toJson):
	 * the version running, the phase, and the release on offer. "" with no
	 * updater, or for a page the guard refuses.
	 */
	@JavascriptInterface
	fun appUpdate(): String = viaInterface(Call.APP_UPDATE).orEmpty()

	/** CHECK: ask the release host now. Guarded: an unknown page cannot make the app ask. */
	@JavascriptInterface
	fun appCheck() {
		viaInterface(Call.APP_CHECK)
	}

	/**
	 * UPDATE: download the release on offer, checked against its signed size
	 * and SHA-256, then install it. Guarded as every write is: only the app's
	 * own pages and known servers may start an install.
	 */
	@JavascriptInterface
	fun appDownload() {
		viaInterface(Call.APP_DOWNLOAD)
	}

	/** Install the release already downloaded (after Android's permission, or a cancelled prompt). */
	@JavascriptInterface
	fun appInstall() {
		viaInterface(Call.APP_INSTALL)
	}

	/** The TV's own IPv4 on its network, or "" when it has none. */
	@JavascriptInterface
	fun tvAddress(): String = viaInterface(Call.TV_ADDRESS).orEmpty()

	/** "192.168.1." — what the address screen writes for the TV, or "" when there is no address. */
	@JavascriptInterface
	fun prefix(): String = viaInterface(Call.PREFIX).orEmpty()

	@JavascriptInterface
	fun defaultPort(): Int = DEFAULT_PORT

	/** The server in use (the last used), or "". */
	@JavascriptInterface
	fun remembered(): String = viaInterface(Call.REMEMBERED).orEmpty()

	/**
	 * A candidate answered: keep it. Adds to the list rather than replacing the
	 * one in use: the library the TV was in still opens on launch until
	 * the new one's library has been opened.
	 */
	@JavascriptInterface
	fun remember(origin: String) {
		viaInterface(Call.REMEMBER, Args.of(origin))
	}

	/** Forgets every server: what this bridge's `forget()` has always meant. */
	@JavascriptInterface
	fun forget() {
		viaInterface(Call.FORGET)
	}

	/** The list, the one in use first (Servers.toJson). */
	@JavascriptInterface
	fun servers(): String = viaInterface(Call.SERVERS) ?: NO_SERVERS

	/** The list, with LOCAL first when [which] is `'local'` (a page from c1195 on). */
	@JavascriptInterface
	fun servers(which: String): String = viaInterface(Call.SERVERS, Args.of(which)) ?: NO_SERVERS

	/** What LOCAL holds, said by LOCAL's own page; ignored from any other. */
	@JavascriptInterface
	fun holds(origin: String, series: String, bytes: String) {
		viaInterface(Call.HOLDS, Args.of(origin, series, bytes))
	}

	/**
	 * Open that server's library. It becomes the one in use once its page has
	 * loaded (MainActivity marks it), so a server that does not answer gets the
	 * not-answering screen for it, never another.
	 */
	@JavascriptInterface
	fun open(origin: String) {
		viaInterface(Call.OPEN, Args.of(origin))
	}

	/** The TV's own name for it; empty gives back the server's name. */
	@JavascriptInterface
	fun rename(origin: String, name: String) {
		viaInterface(Call.RENAME, Args.of(origin, name))
	}

	/** What the server calls itself, said by its own page (the library's layout). */
	@JavascriptInterface
	fun named(origin: String, name: String) {
		viaInterface(Call.NAMED, Args.of(origin, name))
	}

	/** [named]'s write, the guard already asked. */
	private fun nameServer(origin: String, name: String) {
		val s = servers.find(origin) ?: return
		if (name.isBlank() || s.name == name.trim().uppercase()) return
		if (servers.named(origin, name)) host.serversChanged()
	}

	/**
	 * FORGET: the entry, and that origin's cookies, so adding it back
	 * pairs again. Answers the list as it is now, for the page to decide where
	 * to go (the next that answers, or the first screen); refused, it answers "", which the
	 * page reads as "nothing happened". Not "[]", which the page would read
	 * as "that was the last one" and send the TV to the first screen while
	 * every server is still stored; "" leaks nothing and is not a list.
	 */
	@JavascriptInterface
	fun forgetServer(origin: String): String = viaInterface(Call.FORGET_SERVER, Args.of(origin)) ?: NOTHING

	/** FORGET answered in [which]'s shape: `'local'` keeps LOCAL in the answer. */
	@JavascriptInterface
	fun forgetServer(origin: String, which: String): String =
		viaInterface(Call.FORGET_SERVER, Args.of(origin, which)) ?: NOTHING

	/** One server and its cookies, with the guard already asked by the caller. */
	private fun forgetOne(origin: String) {
		val clean = Address.originOf(origin) ?: return
		if (servers.forget(clean)) {
			host.onUi { host.clearCookies(clean) }
			host.serversChanged()
		}
	}

	/** A server that moved: the new address takes that entry's place (the not-answering screen's CHANGE THE ADDRESS). */
	@JavascriptInterface
	fun move(from: String, to: String) {
		viaInterface(Call.MOVE, Args.of(from, to))
	}

	/** + ADD A SERVER: the address screen as ADD A SERVER · 1 OF 2, the app's own page. */
	@JavascriptInterface
	fun addServer() {
		viaInterface(Call.ADD_SERVER)
	}

	/** RENAME, the app's own page: the field above Android's keyboard. */
	@JavascriptInterface
	fun renameServer(origin: String) {
		viaInterface(Call.RENAME_SERVER, Args.of(origin))
	}

	/** The first screen again: the last server was forgotten. */
	@JavascriptInterface
	fun welcome() {
		viaInterface(Call.WELCOME)
	}

	/** Probe `origin` off the page's thread; the answer comes to `window.tsundokuProbe`. */
	@JavascriptInterface
	fun probe(origin: String) {
		viaInterface(Call.PROBE, Args.of(origin))
	}

	fun shutdown() = io.shutdownNow()

	/**
	 * The home address, Wi-Fi first and never a carrier's or a tunnel's: what
	 * the address screen's prefix must be (Network.homeV4 says why a phone needs the skip).
	 */
	private fun ownIpv4(): String? = Network.homeV4(found())

	private fun found(): List<Pair<String, String>> = interfaces()
}

/** Every up interface's IPv4, by name: what the bridge reads the TV's own address from. */
private fun upInterfaces(): List<Pair<String, String>> =
	try {
		NetworkInterface.getNetworkInterfaces()
			?.toList()
			.orEmpty()
			.filter { it.isUp && !it.isLoopback }
			.flatMap { n -> n.inetAddresses.toList().map { n.name to it } }
			.filter { (_, a) -> a is Inet4Address }
			.map { (name, a) -> name to (a.hostAddress ?: "") }
	} catch (_: Exception) {
		emptyList()
	}

/** The `pairing` SharedPreferences as the store's key-value (Servers.KeyValue). */
class PrefsKeyValue(context: Context) : Servers.KeyValue {
	private val prefs = context.getSharedPreferences("pairing", Context.MODE_PRIVATE)

	override fun get(key: String): String? = prefs.getString(key, null)

	// commit, not apply: the activity reads the list again at once (launch,
	// the shortcuts), and a bridge call returns only after the write.
	override fun put(key: String, value: String) {
		prefs.edit().putString(key, value).commit()
	}

	override fun remove(key: String) {
		prefs.edit().remove(key).commit()
	}
}
