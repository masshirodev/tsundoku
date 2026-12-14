package dev.masshiro.tsundoku.tv

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * A page's file input and the phone's sheet (FileChooser.kt): every press is
 * answered, once. The sheet and a real provider are a person's to check
 * (doc/ANDROID.md, "Choosing a file").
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
}
