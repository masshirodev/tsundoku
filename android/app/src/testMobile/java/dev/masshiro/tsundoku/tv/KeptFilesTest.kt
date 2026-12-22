package dev.masshiro.tsundoku.tv

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * That a kept file is on the disk before it takes its name, read from the source
 * as EngineProcessTest reads it: PhoneKeeper needs a Context, and a power cut is
 * the emulator's. This only says the code is in that order; LocalCopierTest and
 * LocalFilesTest are what hold the behaviour.
 */
class KeptFilesTest {
	private val mobile = File("src/mobile/java/dev/masshiro/tsundoku/tv")

	/** A file's code, its comments left out: they name what is not done. */
	private fun code(name: String) =
		mobile.resolve(name).readText().replace(Regex("/\\*.*?\\*/", RegexOption.DOT_MATCHES_ALL), "").replace(Regex("//.*"), "")

	/** The body of the function [signature] opens, to its closing brace at one tab. */
	private fun body(of: String, signature: String): String {
		val at = of.indexOf(signature)
		assertTrue(signature, at >= 0)
		return of.substring(at).substringAfter("{").substringBefore("\n\t}")
	}

	private val keeper = code("PhoneKeeper.kt")

	@Test
	fun `the queue is synced before it takes keep_json's name, and its folder after`() {
		val save = body(keeper, "private fun save()")
		assertTrue(save, save.indexOf("fd.sync()") in 0 until save.indexOf("renameTo(saved)"))
		assertTrue(save, save.indexOf("syncFolder(root)") > save.indexOf("renameTo(saved)"))
	}

	@Test
	fun `a computer's item is synced, file by file and its record last, before its folder is renamed`() {
		val copier = body(code("KeepCopier.kt"), "fun copy(")
		val file = copier.indexOf("output.fd.sync()")
		val record = copier.indexOf("KeepQueue.ITEM_RECORD")
		assertTrue(copier, file in 0 until record)
		assertTrue("the record is synced too", copier.indexOf("out.fd.sync()", record) > record)
		val copy = body(keeper, "private fun copy(item: KeepQueue.Queued)")
		assertTrue(copy, copy.indexOf("syncFolder(part)") in 0 until copy.indexOf("part.renameTo(final)"))
		assertTrue(copy, copy.indexOf("syncFolder(final.parentFile)") > copy.indexOf("part.renameTo(final)"))
	}

	@Test
	fun `a chapter of this phone's is synced after its ZIP is finished, before it is closed and renamed`() {
		val copier = body(code("LocalCopier.kt"), "fun copy(")
		val finish = copier.indexOf("zip.finish()")
		assertTrue(copier, finish >= 0)
		assertTrue(copier, copier.indexOf("sync(file)") > copier.indexOf("zip.flush()") && copier.indexOf("zip.flush()") > finish)
		val fetch = body(keeper, "private fun fetchLocal(")
		assertTrue(fetch, fetch.indexOf("syncFolder(file.parentFile)") > fetch.indexOf("part.renameTo(file)"))
	}

	@Test
	fun `nothing kept is written with writeText, which can't be synced`() {
		for (name in listOf("PhoneKeeper.kt", "KeepCopier.kt", "LocalCopier.kt"))
			assertFalse(name, code(name).contains("writeText("))
	}
}
