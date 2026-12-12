package dev.masshiro.tsundoku.tv

import okhttp3.Cookie
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.net.InetAddress
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * The rules of passing a site's browser check on THIS PHONE (doc/ANDROID.md,
 * "A site's browser check"): what is a check, whose the cookies it leaves are,
 * where the page it runs in may go, and one at a time for each host. No
 * WebView here, so SiteCheckTest runs all of it; the page is [CheckPage].
 */
object SiteCheck {
	/** The cookie that says a browser passed. */
	const val CLEARANCE = "cf_clearance"

	private val CODES = setOf(403, 503)
	private val SERVERS = setOf("cloudflare", "cloudflare-nginx")

	/** The desktop engine's rule (tsundoku-engine, server's CloudflareInterceptor). */
	fun isCheck(code: Int, server: String?): Boolean = isCheckCode(code) && server in SERVERS

	/** The half of it a WebView can say of its own page. */
	fun isCheckCode(code: Int): Boolean = code in CODES

	/**
	 * The cookies of `Set-Cookie` lines a browser holds for [url], each for the
	 * host that set it and no wider: a domain the line names is kept only when
	 * [url]'s host is it or is under it, and it is not a public suffix. A line
	 * that says neither, or says it wrongly, is for the one host. [shared] says
	 * which names are a public suffix (OkHttp's list, which needs Android to read).
	 */
	fun cookies(url: HttpUrl, lines: List<String>, shared: (String) -> Boolean = ::publicSuffix): List<Cookie> =
		lines.mapNotNull { line ->
			val parts = line.split(';')
			val (domains, rest) = parts.partition { it.trim().startsWith("domain=", ignoreCase = true) }
			val one = Cookie.parse(url, rest.joinToString(";")) ?: return@mapNotNull null
			// Chromium writes a host's own cookie with the bare host, and one for all
			// under it with the dot.
			val named = domains.firstOrNull()?.substringAfter('=')?.trim().orEmpty()
			val wide = named.removePrefix(".").lowercase().takeIf { named.startsWith(".") && under(url, it) && !shared(it) }
			if (wide == null) one else widened(one, wide)
		}

	/** What [CookieManager.getCookie][android.webkit.CookieManager.getCookie] says, names and values alone: for [url]'s own host, and over TLS when it is. */
	fun named(url: HttpUrl, header: String?): List<Cookie> =
		header.orEmpty().split("; ").mapNotNull { pair ->
			val name = pair.substringBefore('=', "").trim()
			if (name.isEmpty()) return@mapNotNull null
			runCatching {
				Cookie.Builder().name(name).value(pair.substringAfter('=').trim()).hostOnlyDomain(url.host)
					.apply { if (url.isHttps) secure() }
					.build()
			}.getOrNull()
		}

	private fun under(url: HttpUrl, domain: String): Boolean = url.host == domain || url.host.endsWith(".$domain")

	/** One it can't read about is taken for one: the cookie is then the one host's. */
	private fun publicSuffix(domain: String): Boolean =
		runCatching { "https://$domain/".toHttpUrlOrNull()?.topPrivateDomain() }.getOrNull() == null

	private fun widened(c: Cookie, domain: String): Cookie =
		Cookie.Builder().name(c.name).value(c.value).domain(domain).path(c.path)
			.apply {
				if (c.persistent) expiresAt(c.expiresAt)
				if (c.secure) secure()
				if (c.httpOnly) httpOnly()
			}.build()

	/** The lines that drop [url]'s clearance from a browser, for its host and each one over it. */
	fun dropping(url: HttpUrl): List<String> {
		val gone = "$CLEARANCE=; Path=/; Max-Age=0" + if (url.isHttps) "; Secure" else ""
		val labels = url.host.split('.')
		return listOf(gone) + (0..labels.size - 2).map { "$gone; Domain=${labels.drop(it).joinToString(".")}" }
	}

	/** The clearance in a `name=value; name=value` line, or null. */
	fun clearance(header: String?): String? =
		header.orEmpty().split(';').map { it.trim() }.firstOrNull { it.startsWith("$CLEARANCE=") }?.substringAfter('=')?.ifEmpty { null }

	/** The emulator's made-up site (src/device), which is on this machine: a debug build's to open, and no other's. */
	fun testSite(debug: Boolean): String = if (debug) "127.0.0.1:8791" else ""
}

/**
 * Where a check's page may go: the internet, and nowhere the app keeps
 * something. Not a computer the app is paired with ([known], their hosts),
 * whose cookies may be in the same jar (doc/ANDROID.md says when); not this
 * phone, its network or a tailnet; not THIS PHONE's library or the app's own
 * page. [testSite] is [SiteCheck.testSite]'s.
 */
class CheckRules(
	known: Collection<String>,
	private val testSite: String = "",
	private val lookup: (String) -> List<InetAddress> = { InetAddress.getAllByName(it).toList() }
) {
	private val known = known.map { it.lowercase() }.toSet()
	private val resolved = ConcurrentHashMap<String, Boolean>()

	/** Whether a page or a frame may not go to [url], read without asking the network, so on any thread. */
	fun refuses(url: String): Boolean {
		val at = url.toHttpUrlOrNull() ?: return true
		if (testSite.isNotEmpty() && "${at.host}:${at.port}" == testSite) return false
		if (at.host in known || at.host.endsWith(".invalid") || at.host == BridgeGuard.ASSET_HOST) return true
		return runCatching { PublicAddress.check(at.scheme, at.host) }.isFailure
	}

	/** The same of a request on its way, with what its name leads to: it waits on the network, so never on the main thread. */
	fun refusesRequest(url: String): Boolean {
		// Not the network's: what the page itself holds.
		if (url.startsWith("data:") || url.startsWith("blob:")) return false
		if (refuses(url)) return true
		val host = url.toHttpUrlOrNull()?.host ?: return true
		if (testSite.isNotEmpty() && host == testSite.substringBefore(':')) return false
		return resolved.getOrPut(host) {
			try {
				!lookup(host).all(PublicAddress::isPublic)
			} catch (_: UnknownHostException) {
				// Nothing to reach. The WebView finds that out for itself.
				false
			}
		}
	}

	companion object {
		/**
		 * Whether a service worker's request is one to refuse where every page
		 * of the app shares one browser profile: a script to register, from
		 * anywhere but LOCAL and the computers ([own], their hosts). A worker's
		 * requests are asked of nobody's rules but its own, so a check's page
		 * gets none.
		 */
		fun refusesWorker(url: String, headers: Map<String, String>, own: Collection<String>): Boolean =
			headers.any { (k, v) -> k.equals("service-worker", true) && v.equals("script", true) } &&
				url.toHttpUrlOrNull()?.host !in own
	}
}

/**
 * One check a host at a time. The calls that meet it meanwhile wait for it and
 * use what it earned, and so does one that had gone out before it passed. The
 * page goes on without the call that asked for it: a call has two minutes, and
 * a person may take longer, so the next try finds the cookie. [there] says
 * whether a person could be asked now.
 */
class Checks(private val now: () -> Long, private val there: () -> Boolean, private val run: (Runnable) -> Unit) {
	enum class Outcome {
		PASSED,

		/** The site didn't let the WebView in, with nobody asked. */
		FAILED,

		/** It needs a person, and the app was not in front. */
		NOBODY,

		/** A person was shown the page, and left it. */
		LEFT
	}

	private val running = HashMap<String, FutureTask<Outcome>>()
	private val passedAt = ConcurrentHashMap<String, Long>()
	private val quietUntil = ConcurrentHashMap<String, Pair<Long, Outcome>>()

	/** When a person was last wanted and not had, and whether one was there to be asked. */
	@Volatile private var missed: Pair<Long, Outcome>? = null

	/** Whether [host] let the WebView in, at any time since the app started. */
	fun passed(host: String): Boolean = passedAt.containsKey(host)

	/** How the last check that wanted a person ended without one, if that was since [at]. */
	fun missedSince(at: Long): Outcome? = missed?.takeIf { it.first >= at }?.second

	/** [host] checked again a request that carried its clearance: it isn't asked again for a while. */
	fun refused(host: String) = quiet(host, Outcome.FAILED)

	private fun quiet(host: String, why: Outcome) {
		quietUntil[host] = now() + QUIET_MS to why
	}

	/**
	 * Whether [host] lets the request in now, which went out at [sentAt] and
	 * met its check; waits for [solve], or for the one already running, until
	 * [cancelled].
	 */
	fun pass(host: String, sentAt: Long, cancelled: () -> Boolean, solve: () -> Outcome): Boolean {
		val task: FutureTask<Outcome>
		synchronized(running) {
			if ((passedAt[host] ?: Long.MIN_VALUE) > sentAt) return true
			val other = running[host]
			if (other == null && quietNow(host)) return false
			task = other ?: FutureTask { ended(host, runCatching(solve).getOrDefault(Outcome.FAILED)) }
			if (other == null) {
				running[host] = task
				run(task)
			}
		}
		while (!cancelled()) {
			try {
				return task.get(LOOK_MS, TimeUnit.MILLISECONDS) == Outcome.PASSED
			} catch (_: TimeoutException) {
				continue
			} catch (_: ExecutionException) {
				return false
			}
		}
		return false
	}

	/** The rest of a page's requests, straight after the site or somebody said no, or while there is still nobody to ask. */
	private fun quietNow(host: String): Boolean {
		val (until, why) = quietUntil[host] ?: return false
		if (until <= now() || (why == Outcome.NOBODY && there())) return false
		if (why != Outcome.FAILED) missed = now() to why
		return true
	}

	private fun ended(host: String, outcome: Outcome): Outcome {
		synchronized(running) {
			running.remove(host)
			when (outcome) {
				Outcome.PASSED -> passedAt[host] = now()
				Outcome.FAILED -> Unit
				Outcome.NOBODY, Outcome.LEFT -> missed = now() to outcome
			}
			if (outcome != Outcome.PASSED) quiet(host, outcome)
		}
		return outcome
	}

	companion object {
		/** How long a host that said no, or a person who did, is taken at their word: a page's other requests, not a press a moment later. */
		const val QUIET_MS = 10_000L

		private const val LOOK_MS = 200L
	}
}
