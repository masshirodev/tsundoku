package dev.masshiro.tsundoku.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The door a paired computer's page saves a file through (SaveDoor.kt): who
 * may knock, and with what. The WebView's listener and the sheet behind it are
 * a person's to check (doc/ANDROID.md, "Saving the library").
 */
class SaveDoorTest {
	private val local = LocalSite.ORIGIN
	private val known = mutableListOf("http://192.168.1.20:3000", "https://books.example")
	private var asked = 0
	private val computers = {
		asked++
		known.toList()
	}

	private fun lets(op: String, origin: String?, main: Boolean = true) = SaveDoor.lets(op, origin, main, local, computers)

	@Test fun `a known server's main frame gets each of the six calls`() {
		for (op in listOf("save-about", "save-begin", "save-piece", "save-done", "save-sheet", "save-drop")) {
			assertTrue(op, lets(op, "http://192.168.1.20:3000"))
			assertTrue(op, lets(op, "https://books.example"))
		}
		assertEquals("the six, no more", 6, SaveDoor.OPS.size)
	}

	@Test fun `a sub-frame of a known server is refused`() {
		for (op in SaveDoor.OPS) assertFalse(op, lets(op, "http://192.168.1.20:3000", main = false))
	}

	@Test fun `an origin nobody paired is refused`() {
		assertFalse(lets("save-begin", "https://elsewhere.example"))
		assertFalse(lets("save-begin", "http://192.168.1.21:3000"))
	}

	@Test fun `a known server on another port, or its http twin, is another origin`() {
		assertFalse(lets("save-begin", "http://192.168.1.20:3001"))
		assertFalse(lets("save-begin", "http://192.168.1.20"))
		assertFalse(lets("save-begin", "http://books.example"))
		// The same origin as the WebView may write it: a scheme or host in capitals, the default port.
		assertTrue(lets("save-begin", "HTTPS://Books.Example"))
		assertTrue(lets("save-begin", "https://books.example:443"))
	}

	@Test fun `a server forgotten is refused from its next call, as the list is read at each`() {
		assertTrue(lets("save-begin", "https://books.example"))
		known.remove("https://books.example")
		assertFalse(lets("save-piece", "https://books.example"))
		assertEquals(2, asked)
	}

	@Test fun `LOCAL's own origin is refused, even listed among the computers`() {
		known += local
		for (op in SaveDoor.OPS) assertFalse(op, lets(op, local))
	}

	@Test fun `a call outside the six is refused, even from a known server`() {
		for (op in listOf("engine", "fetch", "files", "file-read", "file-remove", "queue", "queue-control", "", "save-", "SAVE-BEGIN"))
			assertFalse(op, lets(op, "https://books.example"))
	}

	@Test fun `what is not an origin alone is refused`() {
		for (origin in listOf(null, "", "null", "books.example", "file://", "https://books.example/", "https://books.example/api", "https://a@books.example", "data:text/html,x"))
			assertFalse("$origin", lets("save-begin", origin))
	}

	@Test fun `LocalHost hands the door the guard's answer, and its six calls to the one saver LOCAL's listener uses`() {
		val host = File("src/mobile/java/dev/masshiro/tsundoku/tv/LocalHost.kt").readText()
		val door = host.substring(host.indexOf("private fun openSaveDoor(")).substringBefore("\n\t}")
		assertTrue(door, door.contains("WebViewCompat.addWebMessageListener(web, SaveDoor.NAME, setOf(\"*\"))"))
		val guard = door.indexOf("SaveDoor.lets(")
		assertTrue(guard in 0 until door.indexOf("saveCall("))
		// The word goes on only after the listener is added.
		assertTrue(door.indexOf("SaveDoor.AGENT_WORD") > door.indexOf("addWebMessageListener("))
		// And only past the check for listeners at all: without them there is no door.
		val attach = host.substring(host.indexOf("override fun attach(")).substringBefore("\n\t}")
		assertTrue(attach.indexOf("openSaveDoor(web)") > attach.indexOf("WebViewFeature.WEB_MESSAGE_LISTENER"))
		assertTrue(attach.contains("in SaveDoor.OPS -> saveCall("))
	}
}
