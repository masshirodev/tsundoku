package dev.masshiro.tsundoku.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.io.RandomAccessFile

/**
 * A library file taken from the page in pieces, and its copy to a document that may
 * be an earlier file (LibrarySave.kt). Android's sheet and a real provider are not
 * run here: they are a person's to check
 * (doc/ANDROID.md, "Saving the library").
 */
class LibrarySaveTest {
	@get:Rule val cache = TemporaryFolder()

	private val folder by lazy { File(cache.root, "library-save") }
	private val pieces by lazy { SavePieces(folder) }

	private fun begun(): String = pieces.begin().also { assertTrue(it, it.startsWith("OK\n")) }.substringAfter('\n')

	private fun kept() = folder.listFiles().orEmpty().toList()

	@Test fun `pieces are written in order, and the sheet gets the whole file`() {
		val id = begun()
		assertEquals("OK", pieces.piece(id, 0, "one ".toByteArray()))
		assertEquals("OK", pieces.piece(id, 1, "two ".toByteArray()))
		assertNull("not before it is whole", pieces.handOver(id))
		assertEquals("OK", pieces.done(id, 2))
		val out = ByteArrayOutputStream()
		SavePieces.copy(pieces.handOver(id)!!, out)
		assertEquals("one two ", out.toString())
		pieces.back()
		assertEquals(emptyList<File>(), kept())
	}

	@Test fun `a piece missing, repeated or late ends the save with nothing left`() {
		for (bad in listOf(listOf(0, 2), listOf(0, 0), listOf(1))) {
			val id = begun()
			val said = bad.map { pieces.piece(id, it, byteArrayOf(1)) }
			assertTrue("$bad: $said", said.last().startsWith("ERR"))
			assertTrue(pieces.done(id, bad.size).startsWith("ERR"))
			assertEquals(emptyList<File>(), kept())
		}
	}

	@Test fun `fewer pieces than were sent is not a whole file`() {
		val id = begun()
		pieces.piece(id, 0, byteArrayOf(1))
		assertTrue(pieces.done(id, 2).startsWith("ERR"))
		assertNull(pieces.handOver(id))
		assertEquals(emptyList<File>(), kept())
	}

	@Test fun `a second save takes the first one's place, and the first writes nothing into it`() {
		val first = begun()
		pieces.piece(first, 0, "first".toByteArray())
		val second = begun()
		assertEquals(1, kept().size)
		assertTrue(pieces.piece(first, 1, "more".toByteArray()).startsWith("ERR"))
		pieces.drop(first)
		assertEquals("OK", pieces.piece(second, 0, "second".toByteArray()))
		pieces.done(second, 1)
		assertEquals("second", pieces.handOver(second)!!.readText())
	}

	@Test fun `while the sheet is open nothing begins, nothing is dropped, and its file stays`() {
		val id = begun()
		pieces.piece(id, 0, "kept".toByteArray())
		pieces.done(id, 1)
		val file = pieces.handOver(id)!!
		assertTrue(pieces.begin().startsWith("ERR"))
		assertNull(pieces.handOver(id))
		pieces.drop(id)
		pieces.clean()
		assertEquals("kept", file.readText())
		pieces.back()
		assertFalse(file.exists())
		begun()
	}

	@Test fun `CANCEL leaves nothing, and what a killed app left goes at the next start`() {
		val id = begun()
		pieces.piece(id, 0, byteArrayOf(1))
		pieces.drop(id)
		assertEquals(emptyList<File>(), kept())
		assertTrue(pieces.piece(id, 1, byteArrayOf(1)).startsWith("ERR"))

		val left = begun()
		pieces.piece(left, 0, byteArrayOf(1))
		val next = SavePieces(folder)
		next.clean()
		assertEquals(emptyList<File>(), kept())
	}

	@Test fun `an empty id is nobody's`() {
		assertTrue(pieces.piece("", 0, byteArrayOf(1)).startsWith("ERR"))
		assertTrue(pieces.done("", 0).startsWith("ERR"))
		assertNull(pieces.handOver(""))
	}

	@Test fun `a full disk is told from any other failure, wherever it is said`() {
		val full = IOException("write failed", IOException("write failed: ENOSPC (No space left on device)"))
		assertEquals("FULL", SavePieces.written { throw full })
		assertEquals("FULL", SavePieces.written { throw IOException("No space left on device") })
		assertEquals("ERR IOException", SavePieces.written { throw IOException("EACCES") })
	}

	/**
	 * A document on a disk that truncates only when asked to, as Android's own does.
	 * `says` is what its provider answers for a size; `fstat` whether the open file
	 * has one, which a cloud's pipe hasn't; `length`, where given, what the open file
	 * says in its place, as a provider whose open file lags does.
	 */
	private inner class Place(
		before: String,
		private val fstat: Boolean = true,
		private val refuses: String = "",
		private val length: Long? = null,
		private val says: (File) -> Long? = { it.length() }
	) : SavePlace {
		val doc = cache.newFile().also { it.writeText(before) }
		val modes = mutableListOf<String>()

		override fun open(mode: String): SavePlace.Opened? {
			modes += mode
			if (mode == refuses) throw IllegalArgumentException("Bad mode: $mode")
			val file = RandomAccessFile(doc, "rw")
			if ('t' in mode) file.setLength(0)
			val out =
				object : OutputStream() {
					override fun write(b: Int) = file.write(b)

					override fun write(b: ByteArray, off: Int, len: Int) = file.write(b, off, len)

					override fun close() = file.close()
				}
			return SavePlace.Opened(out) { length ?: if (fstat) file.length() else null }
		}

		override fun size() = says(doc)

		override fun remove() = doc.delete()
	}

	private val made by lazy { cache.newFile().also { it.writeText("a new file") } }

	@Test fun `a shorter file over a longer one replaces it whole`() {
		val place = Place("an older and much longer library file")
		assertEquals("OK", SaveCopy.put(made, place))
		assertEquals("a new file", place.doc.readText())
		assertEquals(listOf("wt"), place.modes)
	}

	@Test fun `a place that won't truncate is a failure, asked once, and its earlier file stays`() {
		val place = Place("an older file", refuses = SaveCopy.MODE)
		assertEquals("ERR IllegalArgumentException", SaveCopy.put(made, place))
		assertEquals("an older file", place.doc.readText())
		assertEquals(1, place.modes.size)
		// The sheet's own new document goes.
		val fresh = Place("", refuses = SaveCopy.MODE)
		SaveCopy.put(made, fresh)
		assertFalse(fresh.doc.exists())
	}

	@Test fun `a document of another size after the copy is not a save, and goes`() {
		// An empty document says 0 before the copy, as the sheet's own new one does.
		val wrong = listOf<(File) -> Long?>({ if (it.length() == 0L) 0L else 3L }, { if (it.length() == 0L) 0L else it.length() + 9 })
		for (place in wrong.map { Place("", fstat = false, says = it) }) {
			assertEquals("ERR IOException", SaveCopy.put(made, place) {})
			assertFalse(place.doc.exists())
		}
	}

	@Test fun `a place that can't say its size is believed, and one that is late is waited for`() {
		assertEquals("OK", SaveCopy.put(made, Place("", fstat = false, says = { null })) {})
		var asked = 0
		val late = Place("", fstat = false, says = { if (++asked < 4) 0 else it.length() })
		assertEquals("OK", SaveCopy.put(made, late) {})
		assertEquals(4, asked)
		// The open file's own length is the truth, whatever the provider still says.
		assertEquals("OK", SaveCopy.put(made, Place("", says = { 0 })) { throw AssertionError("waited") })
	}

	@Test fun `an open file that lags is asked about again once closed, and its provider's word stands`() {
		// The open file says 3 bytes; its provider, asked after closing, says the 10 written.
		var asked = 0
		val lags = Place("", length = 3, says = { asked++; it.length() })
		assertEquals("OK", SaveCopy.put(made, lags) { throw AssertionError("waited") })
		assertTrue("a good copy is not removed", lags.doc.exists())
		assertEquals("a new file", lags.doc.readText())
		assertEquals("asked before opening and once after closing", 2, asked)
		// A provider that is late too is waited for, as one with no open size is.
		var late = 0
		val slow = Place("", length = 3, says = { if (++late < 4) 0 else it.length() })
		assertEquals("OK", SaveCopy.put(made, slow) {})
		assertTrue(slow.doc.exists())
	}

	@Test fun `an open file of another size whose provider says nothing is still a failure`() {
		// fstat said so and nobody contradicted it.
		val place = Place("", length = 3, says = { null })
		assertEquals("ERR IOException", SaveCopy.put(made, place) {})
		assertFalse(place.doc.exists())
	}

	@Test fun `an earlier file written over and then lost is said to be gone`() {
		val earlier = Place("an older file", length = 3, says = { if (it.readText() == "an older file") 13L else 3L })
		assertEquals("ERR IOException\ngone", SaveCopy.put(made, earlier) {})
		// And when it could not even be taken away, both are said, `left` first.
		val stuck =
			object : SavePlace by Place("an older file", length = 3, says = { if (it.readText() == "an older file") 13L else 3L }) {
				override fun remove() = false
			}
		assertEquals("ERR IOException\nleft\ngone", SaveCopy.put(made, stuck) {})
		// Never opened: it is as it was, and nothing is said of it.
		val refused = Place("an older file", refuses = SaveCopy.MODE)
		assertEquals("ERR IllegalArgumentException", SaveCopy.put(made, refused))
		assertEquals("an older file", refused.doc.readText())
		// The sheet's own new document was nobody's file: it is not gone, only removed.
		val fresh = Place("", length = 3, says = { if (it.length() == 0L) 0L else 3L })
		assertEquals("ERR IOException", SaveCopy.put(made, fresh) {})
		assertFalse(fresh.doc.exists())
		// A place that can't say what it held is not accused.
		val unsaid = Place("an older file", length = 3, says = { null })
		assertEquals("ERR IOException", SaveCopy.put(made, unsaid) {})
	}

	@Test fun `which size after a copy is a save`() {
		assertTrue(SaveCopy.isWhole(10, 10))
		assertFalse(SaveCopy.isWhole(9, 10))
		assertFalse(SaveCopy.isWhole(11, 10))
		assertFalse(SaveCopy.isWhole(0, 10))
		assertTrue(SaveCopy.isWhole(null, 10))
	}

	@Test fun `nothing is deleted behind an ended app but a document known to be empty`() {
		assertTrue(SaveCopy.mayRemove(0))
		assertFalse(SaveCopy.mayRemove(1))
		assertFalse(SaveCopy.mayRemove(null))

		val older = Place("last month's library")
		assertFalse(SaveCopy.removeIfEmpty(older))
		assertEquals("last month's library", older.doc.readText())
		val unsaid = Place("", says = { null })
		SaveCopy.removeIfEmpty(unsaid)
		assertTrue(unsaid.doc.exists())
		val empty = Place("")
		assertTrue(SaveCopy.removeIfEmpty(empty))
		assertFalse(empty.doc.exists())
	}

	@Test fun `a name is never a path`() {
		assertEquals("a.tsundoku", SavePieces.plainName("../../sdcard/a.tsundoku"))
		assertEquals("a.tsundoku", SavePieces.plainName("C:\\x\\a.tsundoku"))
		assertEquals("tsundoku-library.tsundoku", SavePieces.plainName(".."))
		assertEquals("tsundoku-library.tsundoku", SavePieces.plainName("a/"))
		assertEquals("ab", SavePieces.plainName("a\n\u0000b"))
		assertEquals(200, SavePieces.plainName("x".repeat(999)).length)
		val made = "tsundoku-pixel-8-2026-12-11.tsundoku"
		assertEquals(made, SavePieces.plainName(made))
	}
}
