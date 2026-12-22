package dev.masshiro.tsundoku.tv

import android.content.ActivityNotFoundException
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.StatFs
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

/**
 * A library file taken from LOCAL's page a piece at a time, into one file of
 * the app's cache (doc/LIBRARY-FILE.md, "THIS PHONE"). One save at a time, by
 * the id `begin` gives: a page that was reloaded begins again, and whatever the
 * old one still sends is refused rather than written into the new file.
 *
 * Nothing here is Android's, so the JVM's tests run it. Its answers are the
 * words `src/lib/components/library-file/out.ts` reads.
 */
class SavePieces(private val folder: File) {
	private var id = ""
	private var next = 0
	private var whole = false
	/** Handed to the sheet: nothing begins until that is answered. */
	private var out = false

	private fun file() = File(folder, "$id.part")

	/** What a killed app left behind. */
	@Synchronized
	fun clean() {
		if (!out) folder.listFiles()?.forEach { it.delete() }
	}

	@Synchronized
	fun begin(): String {
		if (out) return "ERR busy"
		drop(id)
		folder.mkdirs()
		id = UUID.randomUUID().toString()
		next = 0
		whole = false
		return written { file().createNewFile() }.let { if (it == OK) "$OK\n$id" else it }
	}

	/** In order, each once: a piece missing or repeated ends the save. */
	@Synchronized
	fun piece(of: String, n: Int, bytes: ByteArray): String {
		if (of != id || id.isEmpty() || whole || out) return "ERR not this save"
		if (n != next) {
			drop(id)
			return "ERR out of order"
		}
		next++
		val answer = written { FileOutputStream(file(), true).use { it.write(bytes) } }
		if (answer != OK) drop(id)
		return answer
	}

	@Synchronized
	fun done(of: String, pieces: Int): String {
		if (of != id || id.isEmpty() || out) return "ERR not this save"
		if (pieces != next) {
			drop(id)
			return "ERR out of order"
		}
		whole = true
		return OK
	}

	/** The whole file, for the sheet, until `back`. */
	@Synchronized
	fun handOver(of: String): File? {
		if (of != id || !whole || out) return null
		out = true
		return file()
	}

	/** The sheet is answered, however it ended: the app keeps no copy. */
	@Synchronized
	fun back() {
		out = false
		drop(id)
	}

	@Synchronized
	fun drop(of: String): String {
		if (of.isNotEmpty() && of == id && !out) {
			file().delete()
			id = ""
		}
		return OK
	}

	companion object {
		const val OK = "OK"
		const val FULL = "FULL"

		fun written(write: () -> Unit): String =
			try {
				write()
				OK
			} catch (e: IOException) {
				if (isFull(e)) FULL else "ERR ${e.javaClass.simpleName}"
			}

		/** Android names the errno, the JVM the sentence; either may be a cause of what was thrown. */
		fun isFull(e: Throwable?): Boolean =
			generateSequence(e) { it.cause }.take(5).any {
				val said = it.message.orEmpty()
				said.contains("ENOSPC") || said.contains("No space left") || said.contains("EDQUOT")
			}

		fun copy(from: File, to: OutputStream) = from.inputStream().use { it.copyTo(to, 64 * 1024) }

		/**
		 * A name with no way out of the folder chosen, as a page's word is never a
		 * path. The server made it, so this changes nothing of one it would make.
		 */
		fun plainName(name: String): String =
			name
				.substringAfterLast('/')
				.substringAfterLast('\\')
				.filter { it >= ' ' && it != '\u007f' }
				.trim()
				.trimStart('.')
				.take(200)
				.ifEmpty { "tsundoku-library.tsundoku" }
	}
}

/** The document a person chose, as `SaveCopy` needs it. */
interface SavePlace {
	/** What is written goes to [stream]; [length] is the document's, null where nobody can say. */
	class Opened(val stream: OutputStream, val length: () -> Long?)

	fun open(mode: String): Opened?

	/** What its provider says it holds, or null. It may lag behind what was just written. */
	fun size(): Long?

	fun remove(): Boolean
}

/**
 * The copy to where the person chose. **That may be a file that was there
 * already**: in Android's sheet a tap on one, confirmed, hands back the earlier
 * file and not a new empty one, and it may be the only copy of a library. So the
 * copy replaces it whole or is no save, and nothing not written to is deleted but
 * what is known to be empty.
 */
object SaveCopy {
	/**
	 * Write and truncate. Plain `w` leaves what a longer file had past the end of a
	 * shorter one (FileUtils.translateModeStringToPosix), which no reader opens. A
	 * provider that won't truncate is a failure, never asked again without it.
	 */
	const val MODE = "wt"

	/** Only an empty document is sure to be the sheet's own. */
	fun mayRemove(size: Long?): Boolean = size == 0L

	/** A place that doesn't say (a cloud's) is believed; one that says otherwise is not. */
	fun isWhole(size: Long?, made: Long): Boolean = size == null || size == made

	fun removeIfEmpty(place: SavePlace): Boolean = mayRemove(place.size()) && place.remove()

	/** How long a provider has to catch up with what was written, when it alone can say. */
	private const val ASKS = 10
	private const val WAIT_MS = 300L

	fun put(from: File, to: SavePlace, pause: () -> Unit = { Thread.sleep(WAIT_MS) }): String {
		// Known to hold something: opening it to write empties it. A place that doesn't say isn't accused.
		val earlier = (to.size() ?: 0L) > 0L
		var opened = false
		val said =
			try {
				SavePieces.written {
					val out = to.open(MODE) ?: throw IOException("no stream")
					opened = true
					val length =
						out.stream.use {
							SavePieces.copy(from, it)
							it.flush()
							out.length()
						}
					// Asked of the open file first. If that doesn't say, or says another size, its
					// provider is asked again now that it is closed, and has the last word where it
					// has one: some providers' open files lag behind what was written. One that
					// says nothing leaves the open file's word standing, another size included.
					val made = from.length()
					if (length != made) {
						val after = settled(to, made, pause)
						if (!isWhole(after ?: length, made)) throw IOException("another size")
					}
				}
			} catch (e: RuntimeException) {
				// A provider's own failure (a SecurityException, an IllegalStateException).
				if (SavePieces.isFull(e)) SavePieces.FULL else "ERR ${e.javaClass.simpleName}"
			}
		if (said == SavePieces.OK) return said
		// Never opened, so never written to: an earlier file is as it was.
		if (!opened) {
			removeIfEmpty(to)
			return said
		}
		val answer = if (to.remove()) said else "$said\nleft"
		// Written over and then not a save: the earlier file is lost either way.
		return if (earlier) "$answer\ngone" else answer
	}

	private fun settled(to: SavePlace, made: Long, pause: () -> Unit): Long? {
		var size = to.size()
		repeat(ASKS) {
			if (isWhole(size, made)) return size
			pause()
			size = to.size()
		}
		return size
	}
}

/**
 * The way out of THIS PHONE for a library file: the pieces into the cache, then
 * Android's own "save to" sheet, then the copy to where the person chose.
 *
 * CREATE_DOCUMENT and not a share, because a share never says whether anything
 * was kept. Its answers: `SAVED\n<downloads or nothing>\n<name>`, `CLOSED`,
 * `FULL`, `NOBODY` (no app answers), `ERR …`; a line `left` on FULL and ERR
 * says that the document could not be taken away again, and a line `gone` (after
 * `left` where both are said) that it was an earlier file, which is lost.
 */
internal class LibrarySaver(private val activity: ComponentActivity) {
	val pieces = SavePieces(File(activity.cacheDir, "library-save"))

	/** Its own thread: the calls arrive in order and are written in order. */
	private val work = Executors.newSingleThreadExecutor()
	private var sheet: ActivityResultLauncher<String>? = null
	private var waiting: ((String) -> Unit)? = null
	private var file: File? = null

	/** From the activity's creation, on its thread. */
	fun start() {
		on { pieces.clean() }
		sheet =
			activity.activityResultRegistry.register(
				"tsundoku-save-library",
				ActivityResultContracts.CreateDocument("application/octet-stream")
			) { to -> chosen(to) }
	}

	fun close() {
		sheet?.unregister()
		work.shutdown()
	}

	fun on(call: () -> Unit) {
		try {
			work.execute(call)
		} catch (_: RejectedExecutionException) {
			// The activity is gone, and the page that asked with it.
		}
	}

	fun about(): String =
		JSONObject()
			.put("model", Build.MODEL ?: "")
			.put("free", runCatching { StatFs(activity.cacheDir.path).availableBytes }.getOrDefault(-1L))
			.toString()

	/** On the main thread, where the sheet is opened and answered. */
	fun ask(id: String, name: String, answer: (String) -> Unit) {
		val made = pieces.handOver(id) ?: return answer("ERR not this save")
		waiting = answer
		file = made
		try {
			sheet?.launch(SavePieces.plainName(name)) ?: end("ERR no sheet")
		} catch (_: ActivityNotFoundException) {
			end("NOBODY")
		}
	}

	private fun end(said: String) {
		val answer = waiting
		waiting = null
		file = null
		pieces.back()
		answer?.invoke(said)
	}

	private fun chosen(to: Uri?) {
		val from = file
		if (from == null || waiting == null) {
			// Android ended the app while its sheet was up, and the file went with
			// it. A document the sheet made is empty and goes too; one the person
			// chose to replace is their earlier file, not touched yet, and stays.
			if (to != null) on { SaveCopy.removeIfEmpty(placeAt(to)) }
			return
		}
		if (to == null) return end("CLOSED")
		on {
			val said = copied(from, to)
			activity.runOnUiThread { end(said) }
		}
	}

	private fun copied(from: File, to: Uri): String {
		val said = SaveCopy.put(from, placeAt(to))
		if (said != SavePieces.OK) {
			Log.w(LOG, "a library file was not written: ${said.replace('\n', ' ')}")
			return said
		}
		val place = if (to.authority == DOWNLOADS) "downloads" else ""
		return "SAVED\n$place\n${nameOf(to)}"
	}

	private fun placeAt(to: Uri) =
		object : SavePlace {
			override fun open(mode: String): SavePlace.Opened? {
				val fd = activity.contentResolver.openFileDescriptor(to, mode) ?: return null
				return SavePlace.Opened(ParcelFileDescriptor.AutoCloseOutputStream(fd)) {
					// What fstat says, or -1 for a provider's pipe.
					fd.statSize.takeIf { it >= 0 }
				}
			}

			override fun size(): Long? =
				runCatching {
					activity.contentResolver.query(to, arrayOf(OpenableColumns.SIZE), null, null, null)?.use {
						if (it.moveToFirst() && !it.isNull(0)) it.getLong(0).takeIf { n -> n >= 0 } else null
					}
				}
					.getOrNull()

			override fun remove() = remove(to)
		}

	private fun remove(to: Uri): Boolean =
		runCatching { DocumentsContract.deleteDocument(activity.contentResolver, to) }.getOrDefault(false)

	/** The name it really has: Android adds ` (1)` to one that is taken, and the person may type another. */
	private fun nameOf(to: Uri): String =
		runCatching {
			activity.contentResolver.query(to, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
				if (it.moveToFirst()) it.getString(0) else null
			}
		}
			.getOrNull()
			.orEmpty()
			.replace('\n', ' ')

	private companion object {
		const val LOG = "TsundokuLocal"

		/** Android's own Downloads. Any other place is not named: it may be a cloud's. */
		const val DOWNLOADS = "com.android.providers.downloads.documents"
	}
}
