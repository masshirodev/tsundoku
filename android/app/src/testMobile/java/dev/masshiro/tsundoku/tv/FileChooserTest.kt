package dev.masshiro.tsundoku.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A page's file input and the phone's sheets (FileChooser.kt): every press is
 * answered, once, whichever sheet it opened; what each sheet's answer becomes;
 * and a folder's walk over a stand-in for its provider. The sheets and a real
 * provider are a person's to check (doc/ANDROID.md, "Choosing a file").
 */
class FileChooserTest {
	private val input = WaitingInput<String>()
	private val said = mutableListOf<String>()
	private var sheets = 0

	private fun press(name: String, opens: Boolean = true) =
		input.ask({ said += "$name=$it" }) {
			if (opens) sheets++
			opens
		}

	@Test fun `a file chosen is the input's`() {
		press("one")
		assertEquals(emptyList<String>(), said)
		input.chosen("file")
		assertEquals(listOf("one=file"), said)
	}

	@Test fun `a sheet closed answers with nothing, and the next press opens another`() {
		press("one")
		input.chosen(null)
		press("two")
		input.chosen("file")
		assertEquals(listOf("one=null", "two=file"), said)
		assertEquals(2, sheets)
	}

	@Test fun `nobody to ask answers with nothing, and the input is not dead`() {
		press("one", opens = false)
		press("two")
		input.chosen("file")
		assertEquals(listOf("one=null", "two=file"), said)
	}

	@Test fun `a second press while the sheet is up lets the first go and takes its file`() {
		press("one")
		press("two")
		assertEquals(listOf("one=null"), said)
		assertEquals("one sheet, not two over each other", 1, sheets)
		input.chosen("file")
		assertEquals(listOf("one=null", "two=file"), said)
	}

	@Test fun `a result nobody waits for is passed by`() {
		input.chosen("file")
		assertEquals(emptyList<String>(), said)
		press("one")
		input.chosen("other")
		input.chosen("late")
		assertEquals(listOf("one=other"), said)
	}

	// ---- several files, and a folder ----

	@Test fun `every sheet answers through the one input: a list whole, and a second press of another sheet takes the first's`() {
		val lists = WaitingInput<List<String>>()
		val got = mutableListOf<List<String>?>()
		var sheets = 0
		val press = { lists.ask({ got.add(it) }) { sheets++; true } }
		press()
		lists.chosen(listOf("a.cbz", "b.cbz", "c.epub"))
		assertEquals(listOf(listOf("a.cbz", "b.cbz", "c.epub")), got)
		// OPEN FILES' sheet is up; a folder's press comes: the first is let go, the sheet kept.
		press()
		press()
		assertEquals(listOf(null), got.drop(1))
		assertEquals(2, sheets)
		lists.chosen(listOf("d.cbz"))
		assertEquals(listOf(null, listOf("d.cbz")), got.drop(1))
	}

	@Test fun `a sheet's answer: nothing for closed or empty, every file chosen otherwise`() {
		assertNull(WaitingInput.chosenOf<String>(null))
		assertNull("OpenMultipleDocuments answers an empty list when closed", WaitingInput.chosenOf(emptyList<String>()))
		assertEquals(listOf("a", "b", "c"), WaitingInput.chosenOf(listOf("a", "b", "c")))
		assertEquals(listOf("a"), WaitingInput.chosenOf(listOf("a")))
	}

	@Test fun `an input's mode is one, several or a folder, and nothing else is shown`() {
		assertEquals(Picking.ONE, Picking.of(0))
		assertEquals(Picking.SEVERAL, Picking.of(1))
		assertEquals("AOSP's hidden MODE_OPEN_FOLDER", Picking.FOLDER, Picking.of(2))
		assertNull("MODE_SAVE", Picking.of(3))
		assertNull(Picking.of(-1))
		assertNull(Picking.of(99))
	}

	/** A provider's tree: each folder's children by id, `/` ending a folder's name. A missing id throws, as a provider that fails. */
	private fun tree(vararg folders: Pair<String, List<String>>): (String) -> List<FolderWalk.Child> {
		val map = folders.toMap()
		return { id ->
			(map[id] ?: throw IllegalStateException("no such folder: $id")).map { name ->
				val dir = name.endsWith("/")
				FolderWalk.Child(if (dir) name.trimEnd('/') else "$id/$name", if (dir) FolderWalk.DIR else "application/zip", name.trimEnd('/').substringAfterLast('/'))
			}
		}
	}

	@Test fun `a folder's files, nested folders included, in the provider's order`() {
		val found =
			FolderWalk.walk(
				"root",
				tree(
					"root" to listOf("a.cbz", "Series/", "b.epub"),
					"Series" to listOf("Vol 1/", "cover.jpg", "Empty/"),
					"Vol 1" to listOf("ch1.cbz", "ch2.cbz"),
					"Empty" to emptyList<String>()
				)
			)
		assertEquals(listOf("root/a.cbz", "root/b.epub", "Series/cover.jpg", "Vol 1/ch1.cbz", "Vol 1/ch2.cbz"), found.files)
		assertEquals(0, found.unread)
		assertFalse(found.cut)
	}

	@Test fun `an empty folder is no files, and a folder of hidden names is passed by`() {
		assertEquals(emptyList<String>(), FolderWalk.walk("root", tree("root" to emptyList<String>())).files)
		val found = FolderWalk.walk("root", tree("root" to listOf(".thumbnails/", ".nomedia", "a.cbz"), ".thumbnails" to List(9000) { "t$it.jpg" }))
		assertEquals(listOf("root/a.cbz"), found.files)
		assertFalse(found.cut)
	}

	@Test fun `the walk stops at its depth and its count, and says it was cut`() {
		// Twelve folders down, a file in each: the root's and MAX_DEPTH more.
		val deep = (0..12).map { d -> (if (d == 0) "root" else "d$d") to listOf("f$d.cbz", "d${d + 1}/") } + ("d13" to emptyList<String>())
		val down = FolderWalk.walk("root", tree(*deep.toTypedArray()))
		assertEquals(FolderWalk.MAX_DEPTH + 1, down.files.size)
		assertEquals("d${FolderWalk.MAX_DEPTH}/f${FolderWalk.MAX_DEPTH}.cbz", down.files.last())
		assertTrue(down.cut)

		val many = FolderWalk.walk("root", tree("root" to List(FolderWalk.MAX_FILES + 10) { "v$it.cbz" }))
		assertEquals(FolderWalk.MAX_FILES, many.files.size)
		assertTrue(many.cut)
		// Exactly the bound is whole.
		val exact = FolderWalk.walk("root", tree("root" to List(FolderWalk.MAX_FILES) { "v$it.cbz" }))
		assertEquals(FolderWalk.MAX_FILES, exact.files.size)
		assertFalse(exact.cut)
	}

	@Test fun `a provider that fails on one folder mid-walk leaves the rest walked, and says so`() {
		val found = FolderWalk.walk("root", tree("root" to listOf("a.cbz", "Gone/", "Here/"), "Here" to listOf("b.cbz")))
		assertEquals(listOf("root/a.cbz", "Here/b.cbz"), found.files)
		assertEquals(1, found.unread)
		// And one that fails at the root is no files at all.
		val none = FolderWalk.walk("nowhere", tree())
		assertEquals(emptyList<String>(), none.files)
		assertEquals(1, none.unread)
	}
}
