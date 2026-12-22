package dev.masshiro.tsundoku.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * What a JVM test can say of the engine's process: which Android has one, and,
 * read from the source as ListenerWiringTest does, what comes first in it and
 * what it must never touch. That no extension finds a cookie of the app's is
 * the emulator's to say (doc/ANDROID.md, "Device checks").
 */
class EngineProcessTest {
	private val mobile = File("src/mobile/java/dev/masshiro/tsundoku/tv")

	/** A file's code, its comments left out: they name what is not done. */
	private fun code(file: File) =
		file.readText().replace(Regex("/\\*.*?\\*/", RegexOption.DOT_MATCHES_ALL), "").replace(Regex("//.*"), "")

	private val service = code(mobile.resolve("EngineService.kt"))

	@Test
	fun `the engine has a process of its own from Android 9 on, where its WebView can have a folder of its own`() {
		assertEquals(listOf(26 to false, 27 to false, 28 to true, 29 to true, 34 to true, 36 to true), listOf(26, 27, 28, 29, 34, 36).map { it to engineApart(it) })
	}

	@Test
	fun `the service is the engine's process's, and nobody else's app can bind it`() {
		val manifest = File("src/mobile/AndroidManifest.xml").readText().replace(Regex("<!--.*?-->", RegexOption.DOT_MATCHES_ALL), "")
		val entry = Regex("<service[^>]*\\.EngineService[^>]*>").find(manifest)!!.value
		assertTrue(entry, entry.contains("android:process=\":engine\""))
		assertTrue(entry, entry.contains("android:exported=\"false\""))
		assertFalse("nothing else is in it", manifest.replace(entry, "").contains("android:process"))
		assertFalse("and the TV app has none", File("src/main/AndroidManifest.xml").readText().contains("android:process") || File("src/tv/AndroidManifest.xml").readText().contains("android:process"))
	}

	@Test
	fun `its WebView's folder is named before anything else, once a process, and OkHttp's list given after`() {
		fun body(of: String) = service.substring(service.indexOf(of)).substringAfter("{").substringBefore("\n\t}").lines().map { it.trim() }.filter { it.isNotEmpty() }
		assertEquals("EngineProcess.open(application)", body("override fun onCreate()")[0])
		assertEquals(
			listOf("if (opened) return", "WebView.setDataDirectorySuffix(FOLDER)", "OkHttp.initialize(app)", "opened = true"),
			body("fun open(app: Application)")
		)
		assertTrue("a flag of the process's, not of a service's", service.indexOf("private var opened") > service.indexOf("private object EngineProcess"))
	}

	@Test
	fun `the engine's side never makes what the app's process writes`() {
		// The app's half is in the service's file too: from its door on, it is the app's.
		val engineSide =
			listOf(service.substringBefore("private class DeskDoor("), code(mobile.resolve("SourceChecks.kt"))) +
				listOf("NetworkHelper.kt", "interceptor/CloudflareInterceptor.kt").map { code(File("src/mobile/java/eu/kanade/tachiyomi/network/$it")) }
		for (file in engineSide)
			for (word in listOf("PhoneKeeper", "keeperOf", "Servers(", "PrefsKeyValue", "CookieManager", "CheckDesk.open", "CheckDesk.missed", "CheckDesk.someoneThere"))
				assertFalse(word, file.contains(word))
	}

	@Test
	fun `the app's side never asks the engine's half, nor starts an engine in its own process`() {
		for (name in listOf("LocalHost.kt", "PhoneKeeper.kt", "CheckPage.kt", "CheckWebView.kt", "KeepService.kt"))
			for (word in listOf("SourceChecks", "EngineHere", "AndroidEngine", "AndroidTarget", "Injekt", "ChallengeLog"))
				assertFalse("$name: $word", code(mobile.resolve(name)).contains(word))
	}

	@Test
	fun `the app's door answers a check's page, whether somebody is there, and that one was missed, and no more`() {
		val door = service.substring(service.indexOf("private class DeskDoor(")).substringBefore("\n}")
		assertEquals(listOf("OPEN", "THERE", "MISSED", "else"), Regex("(?m)^\\t\\t\\t(\\w+) ->").findAll(door).map { it.groupValues[1] }.toList())
		assertEquals(setOf("open", "someoneThere", "missed"), Regex("CheckDesk(?:\\.|::)(\\w+)").findAll(door).map { it.groupValues[1] }.toSet())
	}

	@Test
	fun `a check's page reads the jar only after the rules were asked`() {
		val page = code(mobile.resolve("CheckPage.kt"))
		val begin = page.substring(page.indexOf("private fun begin()")).substringBefore("\n\t}")
		assertTrue(begin.indexOf("rules.refuses(url.toString())") in 0 until begin.indexOf("jar."))
		// And what it read is said through the one way that leaves tsundoku's own out.
		assertEquals(2, Regex("Passage\\.passed\\(").findAll(page).count())
		assertFalse(page.contains("Passage(Checks.Outcome.PASSED"))
	}

	@Test
	fun `this process's copy of the far end is closed before anything is read`() {
		val talk = service.substring(service.indexOf("private fun talk(")).substringBefore("\n}")
		assertTrue(talk.indexOf("far.use {") in 0 until talk.indexOf("Crossing.read("))
		assertTrue(talk.indexOf("transact(") in 0 until talk.indexOf("Crossing.write("))
	}
	@Test
	fun `the engine's door gives each call the test of whether its caller has gone, and the watcher has it`() {
		val door = service.substring(service.indexOf("private class EngineDoor(")).substringBefore("\n}")
		val served = door.lines().single { it.contains("serve(end)") }
		assertFalse(served, served.contains("_ ->"))
		assertTrue(served, served.contains("{ head, body, gone -> EngineProcess.hangUps.during(gone) { EngineHere.handle("))
		// And the watcher is the engine's process's alone: the app's side never starts its thread.
		assertTrue(service.indexOf("val hangUps = HungUpWatch(") in service.indexOf("private object EngineProcess") until service.indexOf("private const val CALL"))
	}

	@Test
	fun `warm goes through handle, and handle's two paths are inside its catch`() {
		val local = code(mobile.resolve("LocalEngine.kt"))
		fun body(of: String) = local.substring(local.indexOf(of)).substringAfter("{").substringBefore("\n\t}")
		assertEquals("handle(app, \"\", \"\")", body("fun warm(app: Application)").trim())
		val handle = body("fun handle(app: Application, head: String, body: String, calls: OpenCalls? = null)")
		val inside = handle.substringAfter("return try {").substringBefore("} catch (_: InterruptedException)")
		assertTrue(handle, inside.contains("holderOf(app).call {") && inside.contains("EngineHere.handle(app, said, body)"))
		assertTrue(handle, handle.contains("catch (e: Exception)"))
		assertFalse("an Error is not an engine that is down", handle.contains("Throwable"))
		assertEquals("one way to the engine in it", 1, Regex("EngineHere\\.handle\\(").findAll(handle).count())
	}

	@Test
	fun `a download's call to the engine passes no OpenCalls, so only the app's process ending hangs it up`() {
		val keeper = code(mobile.resolve("PhoneKeeper.kt"))
		val calls = Regex("LocalEngine\\.handle\\(([^)]*)\\)").findAll(keeper).map { it.groupValues[1] }.toList()
		assertEquals(listOf("context as Application, head, body"), calls)
	}
}
