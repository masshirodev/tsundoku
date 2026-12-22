package dev.masshiro.tsundoku.tv

import org.json.JSONArray
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.Base64
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * The network half of a chapter THIS PHONE downloads for itself
 * (doc/OFFLINE.md, "Downloaded on this phone"): [KeepCopier]'s work, from a
 * source instead of a computer. It asks the app's engine for the chapter's
 * pages, now, then each page, and writes them into a CBZ as they come, the one
 * the server writes on a computer (src/lib/server/engine/worker.ts): pages
 * stored in order, then ComicInfo.xml. One page is in memory at a time.
 *
 * [engine] is LocalEngine.handle and [site] NativeFetch.answer, both in the
 * engine's text frame; [sync] puts what was written on the disk itself. All
 * passed in, so LocalCopierTest runs all of it.
 */
class LocalCopier(
	private val engine: (String, String) -> String,
	private val site: (String, String) -> String,
	private val sync: (FileOutputStream) -> Unit = { it.fd.sync() }
) {
	sealed class Result {
		data class Done(val bytes: Long) : Result()

		data class Failed(val reason: String) : Result()

		/** The engine was never sent this extension, or lost it: LOCAL has the APK. */
		data object NeedsApk : Result()

		data object Cancelled : Result()
	}

	private class Answer(val status: Int, val body: ByteArray)

	/** A page as the engine names it: [url], and the [headers] its source would ask a site's own address with. */
	private class Address(val url: String, val headers: List<Pair<String, String>>)

	/** `STATUS\nName: value\n...\n\nBASE64`, or `ERR <message>` (null here). */
	private fun answer(frame: String): Answer? {
		val blank = frame.indexOf("\n\n")
		if (frame.startsWith("ERR ") || blank < 0) return null
		val status = frame.substringBefore('\n').trim().toIntOrNull() ?: return null
		val body = runCatching { Base64.getMimeDecoder().decode(frame.substring(blank + 2)) }.getOrNull() ?: return null
		return Answer(status, body)
	}

	/**
	 * Fetch [fetch] into [into], the `.part` file the caller renames once this is
	 * [Result.Done]: by then it is whole on the disk, not only in the system's
	 * cache, so a power cut after the rename never leaves an empty or cut chapter
	 * under the chapter's name. [progress] hears the pages in and the pages in
	 * all; [cancelled] is asked between pages.
	 */
	fun copy(
		fetch: KeepQueue.Fetch,
		into: File,
		progress: (Int, Int) -> Unit,
		cancelled: () -> Boolean
	): Result {
		val listed = answer(engine(fetch.head, fetch.body))
		if (listed?.status == 409) return Result.NeedsApk
		if (listed == null || listed.status != 200) return Result.Failed(KeepQueue.REASON_ERROR)
		val pages = addresses(listed.body)
		if (pages.isEmpty()) return Result.Failed(KeepQueue.REASON_ERROR)
		progress(0, pages.size)
		val digits = maxOf(3, pages.size.toString().length)
		return try {
			val parent = into.parentFile
			if (parent == null || !(parent.isDirectory || parent.mkdirs())) return Result.Failed(KeepQueue.REASON_ERROR)
			val file = FileOutputStream(into)
			ZipOutputStream(file.buffered()).use { zip ->
				for ((i, address) in pages.withIndex()) {
					if (cancelled()) return Result.Cancelled
					// Asked twice, as the server asks it. A 404 is no more final than the
					// rest: it is an address the engine forgot, and the next try of the
					// chapter asks for new ones.
					var got = page(address)
					if (picture(got) == null && !cancelled()) got = page(address)
					if (cancelled()) return Result.Cancelled
					val type = picture(got)
					if (got == null || type == null)
						return Result.Failed(if (got == null) KeepQueue.REASON_OFFLINE else KeepQueue.REASON_ERROR)
					zip.stored("${(i + 1).toString().padStart(digits, '0')}.$type", got.body)
					progress(i + 1, pages.size)
				}
				zip.putNextEntry(entry("ComicInfo.xml"))
				zip.write(fetch.info.toByteArray())
				zip.closeEntry()
				// The ZIP's own directory is written by finish(): synced before it, the file
				// on the disk would not be a ZIP. Then the buffer, then the disk.
				zip.finish()
				zip.flush()
				sync(file)
			}
			Result.Done(into.length())
		} catch (_: IOException) {
			Result.Failed(KeepQueue.REASON_ERROR)
		}
	}

	/** Judged by its bytes: a site's error page comes with a 200 and an image's type. */
	private fun picture(a: Answer?): String? = a?.takeIf { it.status == 200 }?.let { imageType(it.body) }

	/** The pages' addresses, in reading order: `imageUrl`, else `url`, as the server reads them. */
	private fun addresses(body: ByteArray): List<Address> =
		runCatching {
			val a = JSONArray(String(body))
			(0 until a.length()).map {
				val p = a.getJSONObject(it)
				val url = (if (p.isNull("imageUrl")) "" else p.optString("imageUrl")).ifEmpty { p.optString("url") }
				val headers = p.optJSONObject("headers")
				Address(url, headers?.keys()?.asSequence()?.map { k -> k to headers.optString(k) }?.toList().orEmpty())
			}
		}.getOrDefault(emptyList())

	/** One page: from the engine when the address is the engine's own, else from the internet and nowhere nearer. */
	private fun page(at: Address): Answer? {
		val own = OWN.find(at.url)?.groupValues?.get(1)
		if (own != null) return answer(engine("GET\n$ENGINE_ORIGIN$own\n", ""))
		val given = at.headers.filter { (k, v) -> k.isNotBlank() && '\n' !in k && '\n' !in v }
		val headers = if (given.any { it.first.equals("user-agent", true) }) given else given + ("User-Agent" to USER_AGENT)
		return answer(
			site("GET\n${at.url}\n$PUBLIC_ONLY: 1\n" + headers.joinToString("") { (k, v) -> "$k: $v\n" }, "")
		)
	}

	private fun entry(name: String) = ZipEntry(name).apply { time = DATE }

	private fun ZipOutputStream.stored(name: String, data: ByteArray) {
		putNextEntry(
			entry(name).apply {
				method = ZipEntry.STORED
				size = data.size.toLong()
				compressedSize = data.size.toLong()
				crc = CRC32().apply { update(data) }.value
			}
		)
		write(data)
		closeEntry()
	}

	companion object {
		/** Where the engine's own addresses point in the app: web/engine-port.js's ENGINE_ORIGIN. */
		const val ENGINE_ORIGIN = "http://engine.tsundoku.invalid"

		/** An address of the engine's proxy, by its own origin or the loopback one the desktop names. */
		private val OWN =
			Regex("^(?:http://engine\\.tsundoku\\.invalid|https?://(?:127\\.0\\.0\\.1|localhost|\\[::1])(?::\\d+)?)(/(?:image|video)/\\S*)$", RegexOption.IGNORE_CASE)

		/** NativeFetch's mark for an address somebody else chose. */
		private const val PUBLIC_ONLY = "x-tsundoku-public"

		/** For a page whose source said none: src/lib/server/engine/protocol.ts, USER_AGENT. */
		private const val USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:139.0) Gecko/20100101 Firefox/139.0"

		/** Noon on 1980-01-02, inside a zip's dates in any time zone: the same chapter is the same file. */
		private const val DATE = 315_662_400_000L

		private fun ByteArray.starts(at: Int, vararg bytes: Int) =
			size >= at + bytes.size && bytes.indices.all { this[at + it].toInt() and 0xff == bytes[it] }

		/** What an image really is, from its first bytes: `imageType` in protocol.ts. */
		fun imageType(b: ByteArray): String? =
			when {
				b.starts(0, 0xff, 0xd8, 0xff) -> "jpg"
				b.starts(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) -> "png"
				b.starts(0, 0x47, 0x49, 0x46, 0x38) -> "gif"
				b.starts(0, 0x52, 0x49, 0x46, 0x46) && b.starts(8, 0x57, 0x45, 0x42, 0x50) -> "webp"
				b.starts(4, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69) && b.size > 11 && b[11].toInt().toChar() in "fs" -> "avif"
				b.starts(0, 0xff, 0x0a) || b.starts(0, 0, 0, 0, 0x0c, 0x4a, 0x58, 0x4c, 0x20) -> "jxl"
				else -> null
			}
	}
}
