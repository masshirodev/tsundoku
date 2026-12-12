package dev.masshiro.tsundoku.tv

import java.io.IOException
import java.net.InetAddress

/** An address that is not on the internet, or not one at all, in the web edition's words for it. */
class NotPublicException(message: String) : IOException(message)

/**
 * Which addresses are on the internet, for a request someone else chose: a
 * novel plugin's, on THIS PHONE (doc/ANDROID.md, "What a plugin may reach").
 * The ranges are src/lib/server/public-ip.ts', the one definition the
 * self-hosted server and the web edition's fetcher share; PublicAddressTest
 * holds every edge. [InetAddress]'s own questions (`isSiteLocalAddress`) are
 * not enough: they miss carrier-grade NAT, where a tailnet lives, among others.
 *
 * Nothing here is OkHttp's or Android's, so the JVM tests run all of it: the
 * resolver and the sender are passed in ([follow]).
 */
object PublicAddress {
	private class Range(text: String) {
		private val bits = text.substringAfter('/').toInt()
		private val prefix = text.substringBefore('/').split('.').map { it.toInt() }

		operator fun contains(b: List<Int>): Boolean {
			var left = bits
			for (i in prefix.indices) {
				if (left <= 0) return true
				val mask = if (left >= 8) 0xff else (0xff shl (8 - left)) and 0xff
				if ((b[i] and mask) != (prefix[i] and mask)) return false
				left -= 8
			}
			return true
		}
	}

	/** IPv4 space that is not global (IANA's special-purpose registry). */
	private val notGlobal = listOf(
		"0.0.0.0/8", // "this network"
		"10.0.0.0/8", // private
		"100.64.0.0/10", // carrier-grade NAT, and a tailnet
		"127.0.0.0/8", // loopback
		"169.254.0.0/16", // link-local
		"172.16.0.0/12", // private
		"192.0.0.0/24", // IETF protocol assignments
		"192.0.2.0/24", // documentation
		"192.88.99.0/24", // the retired 6to4 relay anycast
		"192.168.0.0/16", // private
		"198.18.0.0/15", // benchmarking
		"198.51.100.0/24", // documentation
		"203.0.113.0/24", // documentation
		"224.0.0.0/4", // multicast
		"240.0.0.0/4" // reserved, and the broadcast address
	).map(::Range)

	private fun globalV4(b: List<Int>) = notGlobal.none { b in it }

	/** IPv6 is public only inside 2000::/3, less its documentation and protocol space; one that carries an IPv4 address is judged by it. */
	private fun globalV6(b: List<Int>): Boolean {
		fun zeros(from: Int, to: Int) = b.subList(from, to).all { it == 0 }
		fun v4(at: Int) = globalV4(b.subList(at, at + 4))
		if (zeros(0, 10) && b[10] == 0xff && b[11] == 0xff) return v4(12)
		if (zeros(0, 12)) return false
		if (b[0] == 0 && b[1] == 0x64 && b[2] == 0xff && b[3] == 0x9b && zeros(4, 12)) return v4(12)
		if (b[0] == 0x20 && b[1] == 0x02) return v4(2)
		if ((b[0] and 0xe0) != 0x20) return false
		// 2001::/23, 2001:db8::/32, 3fff::/20.
		if (b[0] == 0x20 && b[1] == 0x01 && (b[2] and 0xfe) == 0) return false
		if (b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x0d && b[3] == 0xb8) return false
		if (b[0] == 0x3f && b[1] == 0xff && (b[2] and 0xf0) == 0) return false
		return true
	}

	/** Whether [address] is a global, routable one. Java hands a mapped IPv6 address over as the IPv4 one inside it. */
	fun isPublic(address: InetAddress): Boolean {
		val b = address.address.map { it.toInt() and 0xff }
		return if (b.size == 4) globalV4(b) else globalV6(b)
	}

	private val localSuffixes = listOf("localhost", "local", "lan", "internal", "home.arpa")

	/** A name that can only be on the reader's own network: `isLocalName` in public-ip.ts. */
	fun isLocalName(host: String): Boolean {
		val name = host.lowercase().removeSuffix(".")
		return '.' !in name || localSuffixes.any { name == it || name.endsWith(".$it") }
	}

	private val dotted = Regex("^\\d{1,3}(\\.\\d{1,3}){3}$")
	private val numeric = Regex("^[\\d.]+$")

	/**
	 * [host] as an address when it is written as one; null for a name. OkHttp
	 * takes any host of digits and dots for an address and never asks its Dns
	 * about it: `127.1` is loopback to it, and so is `2130706433`. No site is
	 * written that way, so one that isn't four numbers is refused unread.
	 */
	private fun literal(host: String): InetAddress? =
		when {
			':' in host || dotted.matches(host) -> InetAddress.getByName(host)
			numeric.matches(host) -> refuse(host)
			else -> null
		}

	/** What [host] resolves to, refused if any of it is not public: the addresses to connect to, and no others. */
	fun resolve(host: String, lookup: (String) -> List<InetAddress>): List<InetAddress> {
		val found = lookup(host)
		if (found.isEmpty() || !found.all(::isPublic)) refuse(host)
		return found
	}

	/**
	 * Refuses an address that is not http(s), or whose host is an address that
	 * is not public or a name that can only be local. [scheme] and [host] are
	 * as the client that will connect reads them, so no second reading of one
	 * address can differ from its own. What a name leads to is [resolve]'s, on
	 * the way to the connection: checked here, it could change before it.
	 */
	fun check(scheme: String, host: String) {
		if (scheme != "http" && scheme != "https") throw NotPublicException("refused: $scheme:")
		val address = literal(host)
		if (if (address != null) !isPublic(address) else isLocalName(host)) refuse(host)
	}

	private fun refuse(host: String): Nothing = throw NotPublicException("refused: $host is not on the internet")

	private const val HOPS = 6

	/**
	 * Sends [first] and every redirect after it, each address checked before
	 * [send] is called with it. [send] must not follow a redirect itself.
	 * [redirect] is the next request an answer asks for, or null for an answer
	 * to keep; it lets go of the one it follows.
	 */
	fun <Q, A> follow(first: Q, address: (Q) -> Pair<String, String>, send: (Q) -> A, redirect: (Q, A) -> Q?): A {
		var request = first
		repeat(HOPS) {
			val (scheme, host) = address(request)
			check(scheme, host)
			val answer = send(request)
			request = redirect(request, answer) ?: return answer
		}
		throw NotPublicException("refused: too many redirects")
	}
}
