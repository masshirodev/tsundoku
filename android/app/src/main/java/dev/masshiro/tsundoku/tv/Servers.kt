package dev.masshiro.tsundoku.tv

/**
 * The servers this TV has paired with (doc/ANDROID.md, "Servers").
 *
 * One entry per origin: the origin, the name the server gives itself (its
 * hostname, as `/pair/tv` says it), the TV's own name for it (empty unless
 * renamed), and when its library was last opened. The one in use is the one
 * opened last: there is no default to mark, as the design decided.
 *
 * Pure apart from [KeyValue], so `ServersTest` pins the store, the migration
 * from the single `address` older versions of this app kept, and the launch choice
 * without an Android runtime. The activity and the bridge share one instance
 * over the `pairing` SharedPreferences.
 *
 * **LOCAL** (doc/ANDROID.md, "This phone's own library"), on the phone and
 * tablet app only: the web edition the app serves at its own [local] origin,
 * THIS PHONE on screen. It is not a line of the list. It has no address to
 * probe, move or forget, no paired cookie and no launcher shortcut, so it is
 * kept under its own key ([KEY_LOCAL]) and [all], [others], [add], [forget],
 * [move] and [named] never see it. What it does share with the computers is
 * being opened, renamed, found and launched: [opened], [rename], [find] and
 * [lastUsed] take it like any server, and [toJson] lists it first for a page
 * that asks for it. With [local] null (the TV) there is none.
 */
class Servers(
	private val kv: KeyValue,
	/** LOCAL's origin on the phone and tablet app (LocalSite.ORIGIN); null on the TV. */
	val local: String? = null,
	private val clock: () -> Long = System::currentTimeMillis
) {
	/** The storage the list lives in: SharedPreferences on the TV, a map in the tests. */
	interface KeyValue {
		fun get(key: String): String?

		fun put(key: String, value: String)

		fun remove(key: String)
	}

	data class Server(
		val origin: String,
		/** What the server calls itself, upper case; "" until it has said. */
		val name: String = "",
		/** What this TV calls it; "" unless renamed. Never sent to the server. */
		val tvName: String = "",
		/** When its library last opened, in ms; 0 for never (added, not yet paired). */
		val opened: Long = 0,
		/** When it was added, in ms: the tie-break between two never opened. */
		val added: Long = 0
	) {
		/** The name a row shows: the TV's, else the server's, else its host. */
		val shown: String
			get() = tvName.ifBlank { name.ifBlank { hostOf(origin) } }
	}

	companion object {
		/** The list, one line per server. */
		const val KEY_SERVERS = "servers"

		/**
		 * The one address older versions of this app remembered, and still the
		 * last used one's origin, kept in step on every write: an older APK
		 * installed over this one then opens the same library rather than the
		 * first screen.
		 */
		const val KEY_ADDRESS = "address"

		/**
		 * LOCAL's own line: the device's name for it, when its library last
		 * opened, and what it last said it holds (series, bytes; -1 before it
		 * has said). Never in [KEY_SERVERS].
		 */
		const val KEY_LOCAL = "local"

		/** A rename longer than a row can show is still kept whole up to this. */
		const val MAX_NAME = 60

		/** "http://192.168.1.23:42143" -> "192.168.1.23:42143": the host a nameless row shows. */
		fun hostOf(origin: String): String = origin.substringAfter("://")

		private fun escape(s: String): String =
			s.replace("\\", "\\\\").replace("\t", "\\t").replace("\n", "\\n").replace("\r", "")

		private fun unescape(s: String): String {
			val out = StringBuilder(s.length)
			var i = 0
			while (i < s.length) {
				val c = s[i]
				if (c == '\\' && i + 1 < s.length) {
					when (s[i + 1]) {
						't' -> out.append('\t')
						'n' -> out.append('\n')
						else -> out.append(s[i + 1])
					}
					i += 2
				} else {
					out.append(c)
					i += 1
				}
			}
			return out.toString()
		}

		/** Splits on tabs that are not escaped. */
		private fun fields(line: String): List<String> {
			val parts = mutableListOf<String>()
			val cur = StringBuilder()
			var i = 0
			while (i < line.length) {
				val c = line[i]
				if (c == '\\' && i + 1 < line.length) {
					cur.append(c).append(line[i + 1])
					i += 2
					continue
				}
				if (c == '\t') {
					parts += cur.toString()
					cur.clear()
				} else {
					cur.append(c)
				}
				i += 1
			}
			parts += cur.toString()
			return parts.map(::unescape)
		}

		fun encode(list: List<Server>): String =
			list.joinToString("\n") {
				listOf(it.origin, it.name, it.tvName, it.opened.toString(), it.added.toString())
					.joinToString("\t", transform = ::escape)
			}

		/**
		 * A line that cannot be read is dropped, not guessed at: the rest still open.
		 *
		 * Every origin is read through [Address.originOf], so an entry stored
		 * before a normalisation comes back normalised: one with its scheme's
		 * own port, or one typed with capitals. Two
		 * lines that then name one origin are one server, and are folded by
		 * [fold] rather than kept twice.
		 */
		fun decode(text: String): List<Server> =
			text.split('\n').mapNotNull { line ->
				if (line.isBlank()) return@mapNotNull null
				val f = fields(line)
				val origin = Address.originOf(f.getOrNull(0)) ?: return@mapNotNull null
				Server(
					origin = origin,
					name = f.getOrNull(1).orEmpty(),
					tvName = f.getOrNull(2).orEmpty(),
					opened = f.getOrNull(3)?.toLongOrNull() ?: 0,
					added = f.getOrNull(4)?.toLongOrNull() ?: 0
				)
			}.groupBy { it.origin }.values.map(::fold)

		/**
		 * Entries that turned out to be one server (`http://Zen.local`
		 * stored beside `http://zen.local`). The one opened last wins, as the
		 * list is ordered, then the one added last; a name the winner lacks
		 * is taken from the others, as [move] carries the TV's name across
		 * only when the entry it lands on has none. Nothing a single entry
		 * held is changed.
		 */
		private fun fold(same: List<Server>): Server {
			val order = same.sortedWith(compareByDescending<Server> { it.opened }.thenByDescending { it.added })
			val win = order.first()
			return win.copy(
				name = win.name.ifBlank { order.firstOrNull { it.name.isNotBlank() }?.name.orEmpty() },
				tvName = win.tvName.ifBlank { order.firstOrNull { it.tvName.isNotBlank() }?.tvName.orEmpty() }
			)
		}

		private fun cleanName(s: String?): String =
			s.orEmpty().replace(Regex("\\s+"), " ").trim().take(MAX_NAME)
	}

	/**
	 * Every server, the one in use first, then by when each was last opened.
	 * Two never opened (added, not paired yet) go newest added first.
	 *
	 * A read that finds no list but the old single address makes that address
	 * a list of one, opened now, so a TV paired by an older version opens
	 * exactly as it did and is never asked to pair again
	 * (its cookie is the WebView's, and nothing here touches it). The jar
	 * scopes cookies by host, not origin: two servers on one host share the
	 * one paired cookie (doc/ANDROID.md, "Limits").
	 */
	@Synchronized
	fun all(): List<Server> {
		val stored = kv.get(KEY_SERVERS)
		val list =
			if (stored != null) {
				decode(stored)
			} else {
				val old = Address.originOf(kv.get(KEY_ADDRESS))
				if (old == null) {
					emptyList()
				} else {
					val now = clock()
					val migrated = listOf(Server(origin = old, opened = now, added = now))
					save(migrated)
					migrated
				}
			}
		return list.sortedWith(compareByDescending<Server> { it.opened }.thenByDescending { it.added })
	}

	/** What LOCAL last said it holds: its series and its bytes on the device, -1 before it said. */
	data class Holds(val series: Long = -1, val bytes: Long = -1)

	/** LOCAL's stored line, read; a missing or broken one is LOCAL never opened nor renamed. */
	private data class LocalLine(val tvName: String = "", val opened: Long = 0, val holds: Holds = Holds())

	private fun localLine(): LocalLine {
		val f = fields(kv.get(KEY_LOCAL) ?: return LocalLine())
		return LocalLine(
			tvName = f.getOrNull(0).orEmpty(),
			opened = f.getOrNull(1)?.toLongOrNull() ?: 0,
			holds = Holds(f.getOrNull(2)?.toLongOrNull() ?: -1, f.getOrNull(3)?.toLongOrNull() ?: -1)
		)
	}

	private fun saveLocal(line: LocalLine) {
		kv.put(
			KEY_LOCAL,
			listOf(line.tvName, line.opened.toString(), line.holds.series.toString(), line.holds.bytes.toString())
				.joinToString("\t", transform = ::escape)
		)
	}

	/**
	 * LOCAL as a server: its origin, the device's name for it, when it last
	 * opened. Its `shown` is that name alone, "" when it has none: THIS PHONE
	 * or THIS TABLET, in the page's language, is the page's to write (it knows
	 * its width and its locale; this store knows neither). Null on the TV.
	 */
	@Synchronized
	fun local(): Server? {
		val origin = local ?: return null
		val line = localLine()
		return Server(origin = origin, tvName = line.tvName, opened = line.opened)
	}

	/** What LOCAL holds, as its own page last said. */
	@Synchronized
	fun holds(): Holds = if (local == null) Holds() else localLine().holds

	/** Whether [origin] is LOCAL's. */
	fun isLocal(origin: String?): Boolean = local != null && Address.originOf(origin) == local

	/**
	 * LOCAL's own page says what it holds (the library's layout, on each
	 * load). True when that changed anything.
	 */
	@Synchronized
	fun held(series: Long, bytes: Long): Boolean {
		if (local == null) return false
		val line = localLine()
		val now = Holds(series.coerceAtLeast(-1), bytes.coerceAtLeast(-1))
		if (line.holds == now) return false
		saveLocal(line.copy(holds = now))
		return true
	}

	/**
	 * The library launch opens: the last used, LOCAL included. Null: nothing
	 * is paired and LOCAL was never opened (the first screen). LOCAL wins only
	 * by having been opened later; one never opened loses to any computer,
	 * even one added and not opened yet, as launch did before LOCAL.
	 */
	@Synchronized
	fun lastUsed(): Server? {
		val computer = all().firstOrNull()
		val here = local()?.takeIf { it.opened > 0 } ?: return computer
		return if (computer == null || here.opened > computer.opened) here else computer
	}

	/**
	 * What a launch with no address opens: the last used ([lastUsed]), else
	 * LOCAL on the phone and tablet app, so a new install lands in this
	 * phone's own library, empty, with its GET STARTED. Null only on the TV
	 * with nothing paired: the first screen. A computer known but never opened
	 * still wins over a LOCAL never opened, as [lastUsed] says.
	 */
	@Synchronized
	fun launch(): Server? = lastUsed() ?: local()

	/** A known server by its origin, LOCAL included: what the bridge's guard and `open` ask. */
	@Synchronized
	fun find(origin: String): Server? {
		val clean = Address.originOf(origin) ?: return null
		if (clean == local) return local()
		return all().firstOrNull { it.origin == clean }
	}

	/** Everyone but [origin], in the list's order: the not-answering screen's OR OPEN ANOTHER. */
	@Synchronized
	fun others(origin: String): List<Server> {
		val clean = Address.originOf(origin)
		return all().filter { it.origin != clean }
	}

	/**
	 * A server answered: keep it. Adds rather than replaces, and never marks
	 * it in use: an add that is left at the code screen must not take launch
	 * away from the library the TV was in.
	 * Returns true when it was new.
	 */
	@Synchronized
	fun add(origin: String): Boolean {
		val clean = Address.originOf(origin) ?: return false
		// LOCAL is never a line of the list: it has no address to pair with.
		if (clean == local) return false
		val list = all()
		if (list.any { it.origin == clean }) return false
		save(list + Server(origin = clean, added = clock()))
		return true
	}

	/** Its library opened: it is the one in use now, and on the next launch. LOCAL too. */
	@Synchronized
	fun opened(origin: String): Boolean {
		if (isLocal(origin)) {
			saveLocal(localLine().copy(opened = clock()))
			return true
		}
		return update(origin) { it.copy(opened = clock()) }
	}

	/** What the server calls itself (the paired page, or the library's own page saying it). */
	@Synchronized
	fun named(origin: String, name: String) = update(origin) { it.copy(name = cleanName(name).uppercase()) }

	/**
	 * The TV's name for it; empty gives the server's own name back (LOCAL's:
	 * THIS PHONE again). Kept on the device only.
	 */
	@Synchronized
	fun rename(origin: String, tvName: String): Boolean {
		if (isLocal(origin)) {
			val line = localLine()
			val name = cleanName(tvName)
			if (line.tvName == name) return false
			saveLocal(line.copy(tvName = name))
			return true
		}
		return update(origin) { it.copy(tvName = cleanName(tvName)) }
	}

	/** Removes it. The caller clears its cookies (the WebView's, not this store's). */
	@Synchronized
	fun forget(origin: String): Boolean {
		val clean = Address.originOf(origin) ?: return false
		val list = all()
		if (list.none { it.origin == clean }) return false
		save(list.filter { it.origin != clean })
		return true
	}

	/**
	 * A server that moved (the not-answering screen's CHANGE THE ADDRESS for that entry): the new
	 * address takes the entry's place and keeps the TV's name for it. The
	 * server's own name is asked again, since it may not be the same computer.
	 * If the new address is already another entry, that entry stays and the
	 * old one goes, taking the TV's name across only if the other had none.
	 */
	@Synchronized
	fun move(from: String, to: String): Boolean {
		val old = Address.originOf(from) ?: return false
		val new = Address.originOf(to) ?: return false
		if (old == new) return false
		// A computer never takes LOCAL's origin, and LOCAL has no address to change.
		if (old == local || new == local) return false
		val list = all()
		val was = list.firstOrNull { it.origin == old } ?: return false
		val there = list.firstOrNull { it.origin == new }
		val next =
			if (there != null) {
				list.filter { it.origin != old }.map {
					if (it.origin == new && it.tvName.isBlank()) it.copy(tvName = was.tvName) else it
				}
			} else {
				list.map { if (it.origin == old) it.copy(origin = new, name = "", opened = it.opened) else it }
			}
		save(next)
		return true
	}

	/**
	 * The list as the pages read it (`window.TsundokuTV.servers()`), the one in
	 * use first.
	 *
	 * [withLocal] is a page that asks for LOCAL (`servers('local')`, this
	 * app's pages and a computer's from c1195 on): LOCAL is then the first
	 * entry, always, whichever is in use (doc/ANDROID.md, "Servers"), marked
	 * `"local": true`, with what it holds and the device's [free] bytes, and
	 * `inUse` is the newest opened of all of them. A page that does not ask
	 * (a computer serving an older web app) gets the list exactly as before
	 * LOCAL: it would probe LOCAL's address and offer to FORGET it.
	 */
	@Synchronized
	fun toJson(withLocal: Boolean = false, free: Long = -1, downloaded: Long = 0): String {
		val list = all()
		val here = if (withLocal) local() else null
		val inUse = (if (here != null) lastUsed() else list.firstOrNull())?.origin
		val rows = list.map {
			"{" +
				"\"origin\":${json(it.origin)}," +
				"\"name\":${json(it.name)}," +
				"\"tvName\":${json(it.tvName)}," +
				"\"shown\":${json(it.shown)}," +
				"\"opened\":${it.opened}," +
				"\"inUse\":${it.origin == inUse}" +
				"}"
		}
		val first =
			here?.let {
				val holds = holds()
				"{" +
					"\"origin\":${json(it.origin)}," +
					"\"name\":\"\"," +
					"\"tvName\":${json(it.tvName)}," +
					"\"shown\":${json(it.tvName)}," +
					"\"opened\":${it.opened}," +
					"\"inUse\":${it.origin == inUse}," +
					"\"local\":true," +
					"\"series\":${holds.series}," +
					// Its page counts its own storage; the chapters it downloaded are the app's files.
					"\"bytes\":${if (holds.bytes < 0) holds.bytes else holds.bytes + downloaded}," +
					"\"free\":$free" +
					"}"
			}
		return (listOfNotNull(first) + rows).joinToString(",", "[", "]")
	}

	private fun update(origin: String, change: (Server) -> Server): Boolean {
		val clean = Address.originOf(origin) ?: return false
		val list = all()
		if (list.none { it.origin == clean }) return false
		save(list.map { if (it.origin == clean) change(it) else it })
		return true
	}

	private fun save(list: List<Server>) {
		kv.put(KEY_SERVERS, encode(list))
		val last = list.sortedWith(compareByDescending<Server> { it.opened }.thenByDescending { it.added }).firstOrNull()
		if (last == null) kv.remove(KEY_ADDRESS) else kv.put(KEY_ADDRESS, last.origin)
	}
}

/** A JSON string literal, for the little JSON the bridge hands the pages. */
internal fun json(s: String): String {
	val out = StringBuilder("\"")
	for (c in s) {
		when {
			c == '"' -> out.append("\\\"")
			c == '\\' -> out.append("\\\\")
			c == '\n' -> out.append("\\n")
			c == '\r' -> out.append("\\r")
			c == '\t' -> out.append("\\t")
			c < ' ' || c == '\u2028' || c == '\u2029' -> out.append(String.format("\\u%04x", c.code))
			else -> out.append(c)
		}
	}
	return out.append('"').toString()
}
