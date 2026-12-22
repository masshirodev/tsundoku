package dev.masshiro.tsundoku.tv

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files

/**
 * THIS PHONE's own chapters on the disk (LocalFiles.kt). Every path is LOCAL's
 * page's word, so most of this is what it must not reach: the queue beside it,
 * a computer's kept files, the rest of the app's storage.
 */
class LocalFilesTest {
	@get:Rule val folder = TemporaryFolder()

	private lateinit var kept: File
	private lateinit var files: LocalFiles

	@Before
	fun world() {
		kept = folder.newFolder("kept")
		files = LocalFiles(File(kept, "local"))
		put("local/Made Up (EN)/A Strip/Ch. 1.cbz", "one")
		put("local/Made Up (EN)/A Strip/Ch. 2.cbz", "two two")
		put("https___zen.example_8443/12/3/p0", "a computer's")
		put("keep.json", "{}")
	}

	private fun put(path: String, text: String) = File(kept, path).apply { parentFile!!.mkdirs() }.writeText(text)

	@Test
	fun `lists whole chapters alone, and reads a range of one`() {
		put("local/Made Up (EN)/A Strip/Ch. 3.cbz.part", "half")
		put("local/Made Up (EN)/A Strip/notes.txt", "no")
		put("local/loose.cbz", "no")
		assertEquals(
			listOf("Made Up (EN)/A Strip/Ch. 1.cbz" to 3L, "Made Up (EN)/A Strip/Ch. 2.cbz" to 7L),
			files.list().map { it.path to it.bytes }.sortedBy { it.first }
		)
		assertEquals(10L, files.bytes())
		val two = "Made Up (EN)/A Strip/Ch. 2.cbz"
		assertArrayEquals("wo t".toByteArray(), files.read(two, 1, 5))
		assertArrayEquals("two".toByteArray(), files.read(two, 4, 999))
		assertArrayEquals(ByteArray(0), files.read(two, 50, 60))
		assertNull(files.read(two, -1, 5))
		assertNull(files.read(two, 5, 1))
		assertNull(files.read("Made Up (EN)/A Strip/Ch. 9.cbz", 0, 1))
	}

	@Test
	fun `no path leads out of its folder`() {
		for (
			bad in listOf(
				"../https___zen.example_8443/12/3/p0",
				"../../kept/keep.json",
				"Made Up (EN)/../../keep.json",
				"Made Up (EN)/../x.cbz",
				"./A Strip/Ch. 1.cbz",
				"/etc/passwd/x.cbz",
				"Made Up (EN)/A Strip/../Ch. 1.cbz",
				"Made Up (EN)/A Strip/Ch. 1.cbz/",
				"Made Up (EN)/A Strip/Ch. 1.cbz\u0000",
				"Made Up (EN)\\A Strip\\Ch. 1.cbz",
				""
			)
		) {
			assertNull(bad, files.at(bad))
			assertNull(bad, files.part(bad))
			assertNull(bad, files.read(bad, 0, 10))
			assertEquals(bad, 0L, files.remove(bad))
		}
		assertTrue(File(kept, "keep.json").isFile)
		assertTrue(File(kept, "https___zen.example_8443/12/3/p0").isFile)
	}

	@Test
	fun `a link is neither listed, read nor removed, wherever it leads`() {
		put("https___zen.example_8443/12/secret.cbz", "a computer's")
		val strip = File(kept, "local/Made Up (EN)/A Strip")
		Files.createSymbolicLink(File(strip, "out.cbz").toPath(), File(kept, "https___zen.example_8443/12/secret.cbz").toPath())
		Files.createSymbolicLink(File(kept, "local/Made Up (EN)/Away").toPath(), File(kept, "https___zen.example_8443/12").toPath())
		assertEquals(2, files.list().size)
		for (path in listOf("Made Up (EN)/A Strip/out.cbz", "Made Up (EN)/Away/secret.cbz")) {
			assertNull(files.at(path))
			assertNull(files.read(path, 0, 5))
			assertEquals(0L, files.remove(path))
		}
		assertTrue(File(kept, "https___zen.example_8443/12/secret.cbz").isFile)
	}

	@Test
	fun `a chapter removed takes the folders it leaves empty, and twice is nothing`() {
		assertEquals(3L, files.remove("Made Up (EN)/A Strip/Ch. 1.cbz"))
		assertEquals(0L, files.remove("Made Up (EN)/A Strip/Ch. 1.cbz"))
		assertTrue(File(kept, "local/Made Up (EN)/A Strip").isDirectory)
		assertEquals(7L, files.remove("Made Up (EN)/A Strip/Ch. 2.cbz"))
		assertFalse(File(kept, "local/Made Up (EN)").exists())
		assertTrue(File(kept, "local").isDirectory)
	}

	@Test
	fun `a start drops what was being written, and nothing whole`() {
		put("local/Made Up (EN)/A Strip/Ch. 3.cbz.part", "half")
		put("local/Other (EN)/Alone/Ch. 1.cbz.part", "half")
		files.tidy()
		assertEquals(2, files.list().size)
		assertFalse(File(kept, "local/Made Up (EN)/A Strip/Ch. 3.cbz.part").exists())
		assertFalse(File(kept, "local/Other (EN)").exists())
	}

	@Test
	fun `a name too long for the disk is refused before anything is fetched for it`() {
		assertTrue(LocalFiles.safe("a/b/${"c".repeat(246)}.cbz"))
		assertFalse(LocalFiles.safe("a/b/${"c".repeat(247)}.cbz"))
		// Three bytes each in UTF-8, as a Japanese title is.
		assertFalse(LocalFiles.safe("a/${"あ".repeat(84)}/c.cbz"))
	}
	@Test
	fun `a chapter of 0 bytes is not listed, nor counted`() {
		put("local/Made Up (EN)/A Strip/Ch. 3.cbz", "")
		assertEquals(
			listOf("Made Up (EN)/A Strip/Ch. 1.cbz", "Made Up (EN)/A Strip/Ch. 2.cbz"),
			files.list().map { it.path }.sorted()
		)
		assertEquals(10L, files.bytes())
	}

	@Test
	fun `a start drops a chapter of 0 bytes too, and the folders it leaves empty`() {
		put("local/Made Up (EN)/A Strip/Ch. 3.cbz", "")
		put("local/Other (EN)/Alone/Ch. 1.cbz", "")
		files.tidy()
		assertFalse(File(kept, "local/Made Up (EN)/A Strip/Ch. 3.cbz").exists())
		assertFalse(File(kept, "local/Other (EN)").exists())
		assertEquals("the whole ones stay", listOf(3L, 7L), files.list().map { it.bytes }.sorted())
	}
}
