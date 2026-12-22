package dev.masshiro.tsundoku.tv

import dev.masshiro.tsundoku.tv.LocalCopier.Result
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.FileOutputStream
import java.util.Base64
import java.util.zip.ZipFile

/**
 * A chapter THIS PHONE fetches for itself (LocalCopier.kt), against an engine
 * made up here. It answers in the real one's frame and forgets its tokens when
 * told to; it runs no extension.
 */
class LocalCopierTest {
	@get:Rule val folder = TemporaryFolder()

	private val asked = mutableListOf<String>()
	private val outside = mutableListOf<String>()
	private val told = mutableListOf<Pair<Int, Int>>()
	private var list: () -> String = { listed("http://engine.tsundoku.invalid/image/a", "http://127.0.0.1:8080/image/b") }
	private var page: (String) -> String = { frame(200, jpeg(it.last())) }
	private var site: (String) -> String = { frame(200, jpeg('s')) }

	/** What the copier does to put the chapter on the disk: the real sync, unless a case says otherwise. */
	private var synced: (FileOutputStream) -> Unit = { it.fd.sync() }
	private var syncs = 0
	private lateinit var part: File

	private fun jpeg(n: Char) = byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte(), 0xe0.toByte()) + ByteArray(3000) { n.code.toByte() }

	private fun frame(status: Int, body: ByteArray) =
		"$status\nContent-Type: image/jpeg\n\n" + Base64.getEncoder().encodeToString(body)

	private fun listed(vararg urls: String) =
		frame(200, JSONArray(urls.mapIndexed { i, u -> JSONObject().put("index", i).put("url", "").put("imageUrl", u) }).toString().toByteArray())

	private val copier =
		LocalCopier(
			engine = { head, body ->
				val url = head.split('\n')[1]
				asked += if (url.endsWith("/dalvik")) "dalvik $body" else url
				if (url.endsWith("/dalvik")) list() else page(url)
			},
			site = { head, _ ->
				outside += head
				site(head)
			},
			sync = {
				syncs++
				synced(it)
			}
		)
	private val fetch =
		KeepQueue.Fetch("Made Up (EN)/A Strip/Ch. 1.cbz", "POST\nhttp://engine.tsundoku.invalid/dalvik\n", "Ym9keQ==", "<ComicInfo><Title>Ch. 1</Title></ComicInfo>")

	@Before
	fun world() {
		part = File(folder.root, "Made Up (EN)/A Strip/Ch. 1.cbz.part")
	}

	private fun copy(cancelled: () -> Boolean = { false }) =
		copier.copy(fetch, part, { done, of -> told += done to of }, cancelled)

	@Test
	fun `asks for the pages now, and writes them in order with the ComicInfo it was given`() {
		val done = copy()
		assertTrue(done is Result.Done)
		assertEquals(part.length(), (done as Result.Done).bytes)
		// The call is LOCAL's own, body and all; a loopback address is the engine's too.
		assertEquals(
			listOf("dalvik Ym9keQ==", "http://engine.tsundoku.invalid/image/a", "http://engine.tsundoku.invalid/image/b"),
			asked
		)
		assertEquals(listOf(0 to 2, 1 to 2, 2 to 2), told)
		ZipFile(part).use { zip ->
			assertEquals(listOf("001.jpg", "002.jpg", "ComicInfo.xml"), zip.entries().asSequence().map { it.name }.toList())
			assertArrayEquals(jpeg('b'), zip.getInputStream(zip.getEntry("002.jpg")).readBytes())
			assertEquals(fetch.info, String(zip.getInputStream(zip.getEntry("ComicInfo.xml")).readBytes()))
			// Stored, as the server writes them: a page is compressed already.
			assertEquals(zip.getEntry("001.jpg").size, zip.getEntry("001.jpg").compressedSize)
		}
		assertTrue(outside.isEmpty())
	}

	@Test
	fun `the same chapter is the same file, whenever it is written`() {
		copy()
		val first = part.readBytes()
		Thread.sleep(2100)
		copy()
		assertArrayEquals(first, part.readBytes())
	}

	@Test
	fun `a page at a site's own address goes out marked, so to the internet or nowhere`() {
		list = { listed("https://cdn.example.org/image/1.jpg", "http://192.168.1.1/image/2.jpg") }
		site = { head -> if (head.contains("192.168")) "ERR refused: 192.168.1.1 is not on the internet" else frame(200, jpeg('s')) }
		assertEquals(Result.Failed(KeepQueue.REASON_OFFLINE), copy())
		assertTrue(outside.all { it.contains("\nx-tsundoku-public: 1\n") })
		assertEquals("GET\nhttps://cdn.example.org/image/1.jpg", outside.first().split('\n').take(2).joinToString("\n"))
		assertEquals(1, asked.size)
	}

	@Test
	fun `such a page is asked as its source would ask it, its Referer included`() {
		val page =
			JSONObject().put("imageUrl", "https://cdn.example.org/1.jpg")
				.put("headers", JSONObject().put("Referer", "https://example.org/").put("User-Agent", "its own").put("X-Bad", "a\nx-tsundoku-public: 0"))
		list = { frame(200, JSONArray().put(page).toString().toByteArray()) }
		assertTrue(copy() is Result.Done)
		val lines = outside.single().trim().split('\n')
		assertEquals(listOf("GET", "https://cdn.example.org/1.jpg", "x-tsundoku-public: 1"), lines.take(3))
		assertEquals(setOf("Referer: https://example.org/", "User-Agent: its own"), lines.drop(3).toSet())
	}

	@Test
	fun `an extension the engine does not have is LOCAL's to send, not a failure`() {
		list = { frame(409, "{}".toByteArray()) }
		assertEquals(Result.NeedsApk, copy())
		assertFalse(part.exists())
	}

	@Test
	fun `an address the engine forgot is tried again later, and is never 'gone'`() {
		page = { if (it.endsWith("b")) frame(404, "Image not found".toByteArray()) else frame(200, jpeg('a')) }
		assertEquals(Result.Failed(KeepQueue.REASON_ERROR), copy())
		assertEquals(2, asked.count { it.endsWith("/b") })
	}

	@Test
	fun `an error page with a 200 and an image's type is not a page`() {
		page = { frame(200, "<!DOCTYPE html><title>Just a moment...</title>".toByteArray()) }
		assertEquals(Result.Failed(KeepQueue.REASON_ERROR), copy())
	}

	@Test
	fun `a chapter with no pages, or a source that fails, is a failed try`() {
		for (answer in listOf(listed(), frame(500, "boom".toByteArray()), frame(200, "not json".toByteArray()), "ERR the engine stopped", "nonsense")) {
			list = { answer }
			assertEquals(answer.take(20), Result.Failed(KeepQueue.REASON_ERROR), copy())
		}
	}

	@Test
	fun `cancelled midway, it asks for nothing more`() {
		var left = 2
		assertEquals(Result.Cancelled, copy { left-- <= 0 })
		assertEquals(2, asked.size)
	}

	@Test
	fun `a page cut off midway is asked once more`() {
		var first = true
		page = {
			if (it.endsWith("a") && first) {
				first = false
				"ERR unexpected end of stream"
			} else frame(200, jpeg('x'))
		}
		assertTrue(copy() is Result.Done)
		assertEquals(2, asked.count { it.endsWith("/a") })
	}

	@Test
	fun `a picture is told by its bytes, as the server tells it`() {
		fun bytes(vararg b: Int) = ByteArray(16).also { out -> b.forEachIndexed { i, v -> out[i] = v.toByte() } }
		assertEquals("jpg", LocalCopier.imageType(bytes(0xff, 0xd8, 0xff)))
		assertEquals("png", LocalCopier.imageType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)))
		assertEquals("gif", LocalCopier.imageType("GIF89a..........".toByteArray()))
		assertEquals("webp", LocalCopier.imageType("RIFF....WEBP....".toByteArray()))
		assertEquals("avif", LocalCopier.imageType("....ftypavif....".toByteArray()))
		assertEquals("avif", LocalCopier.imageType("....ftypavis....".toByteArray()))
		assertEquals("jxl", LocalCopier.imageType(bytes(0xff, 0x0a)))
		assertEquals(null, LocalCopier.imageType("....ftypisom....".toByteArray()))
		assertEquals(null, LocalCopier.imageType(ByteArray(0)))
	}
	@Test
	fun `the chapter is whole on the disk when it is synced, before it is closed`() {
		var onDisk: List<String>? = null
		var info: String? = null
		var stillOpen = false
		synced = { out ->
			stillOpen = out.fd.valid()
			out.fd.sync()
			// What a power cut right now would leave: read back from the file, not the stream.
			ZipFile(part).use { zip ->
				onDisk = zip.entries().asSequence().map { it.name }.toList()
				info = String(zip.getInputStream(zip.getEntry("ComicInfo.xml")).readBytes())
			}
		}
		assertTrue(copy() is Result.Done)
		assertEquals(1, syncs)
		assertTrue("synced before it was closed", stillOpen)
		assertEquals(listOf("001.jpg", "002.jpg", "ComicInfo.xml"), onDisk)
		assertEquals(fetch.info, info)
	}

	@Test
	fun `a chapter cancelled or failed is never synced`() {
		assertEquals(Result.Cancelled, copy { asked.size >= 2 })
		page = { frame(200, "<!DOCTYPE html>".toByteArray()) }
		assertEquals(Result.Failed(KeepQueue.REASON_ERROR), copy())
		assertEquals(0, syncs)
	}

	@Test
	fun `a sync the disk refuses is a failed try, not a chapter`() {
		synced = { throw java.io.SyncFailedException("sync failed") }
		assertEquals(Result.Failed(KeepQueue.REASON_ERROR), copy())
	}
}
