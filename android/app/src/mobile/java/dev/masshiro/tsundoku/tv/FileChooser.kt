package dev.masshiro.tsundoku.tv

import android.content.ActivityNotFoundException
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import android.util.Log
import android.webkit.ValueCallback
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

/**
 * Who a page's file input is waiting for (doc/ANDROID.md, "Choosing a file").
 *
 * **A WebView's input is dead until its callback is answered**, with null when
 * nothing was chosen: no other press on it does anything before the page is
 * loaded again. So every way out of here answers it, once.
 *
 * Nothing here is Android's, so the JVM's tests run it.
 */
class WaitingInput<T> {
	private var waiting: ((T?) -> Unit)? = null
	private var up = false

	/**
	 * [show] opens the sheet, and answers false when nothing on the phone can. A
	 * second call while one is up (the page was loaded again behind it) lets the
	 * first go and takes the sheet that is already there.
	 */
	fun ask(answer: (T?) -> Unit, show: () -> Boolean) {
		val before = waiting
		waiting = answer
		before?.invoke(null)
		if (up) return
		up = true
		if (!show()) chosen(null)
	}

	/** Nobody may be waiting: Android can end the app behind its own sheet, and answer the next one. */
	fun chosen(value: T?) {
		val answer = waiting
		waiting = null
		up = false
		answer?.invoke(value)
	}

	companion object {
		/** What an input is answered: nothing for a sheet closed or a folder with no files, never an empty list. */
		fun <T> chosenOf(list: List<T>?): List<T>? = list?.takeIf { it.isNotEmpty() }
	}
}

/**
 * A folder's files, as the person's chosen tree lists them: walked through its
 * provider one folder at a time, never copied. Only ids cross; the app makes
 * each a document Uri the WebView reads like any chosen file.
 *
 * Bounded, as a tree is the person's whole disk if they choose its root:
 * [MAX_DEPTH] folders down (a library is series, volume, chapter, a few more for
 * an author's or a shelf's folder above them) and [MAX_FILES] files (a large
 * library's volumes, with room; past it the page would copy for an hour). A
 * name starting with `.` is passed by, folder or file: Android's `.thumbnails`
 * alone can hold thousands. A folder its provider will not list (it throws, or
 * answers nothing) is passed by and the rest still walked.
 *
 * Nothing here is Android's, so the JVM's tests run it.
 */
object FolderWalk {
	const val MAX_DEPTH = 8
	const val MAX_FILES = 5000

	/** DocumentsContract.Document.MIME_TYPE_DIR, written out so the JVM's tests need no Android. */
	const val DIR = "vnd.android.document/directory"

	/** One entry of a folder, as its provider lists it. */
	data class Child(val id: String, val mime: String?, val name: String?)

	/** What a walk found: the files' ids, in the provider's order, folder by folder, and what it passed by. */
	data class Found(val files: List<String>, val unread: Int, val cut: Boolean)

	fun walk(root: String, children: (String) -> List<Child>): Found {
		val files = mutableListOf<String>()
		var unread = 0
		var cut = false
		// Depth first, in the provider's order: a stack of (folder, its depth), the next one last.
		val stack = ArrayDeque<Pair<String, Int>>()
		stack.addLast(root to 0)
		while (stack.isNotEmpty()) {
			val (folder, depth) = stack.removeLast()
			val listed = runCatching { children(folder) }.getOrNull()
			if (listed == null) {
				unread++
				continue
			}
			val below = mutableListOf<String>()
			for (child in listed) {
				if (child.name.orEmpty().startsWith(".")) continue
				if (child.mime == DIR) {
					if (depth < MAX_DEPTH) {
						below.add(child.id)
					} else {
						cut = true
					}
					continue
				}
				if (files.size >= MAX_FILES) return Found(files, unread, cut = true)
				files += child.id
			}
			for (id in below.asReversed()) stack.addLast(id to depth + 1)
		}
		return Found(files, unread, cut)
	}
}

/**
 * The phone's own file sheets for a page's file input, on THIS PHONE and on a
 * paired computer's page alike, since it is the person who chooses: one file
 * (OPEN A FILE), several (OPEN FILES, and OPEN A FOLDER on a phone, which picks
 * files), or a folder. Of any type: a provider has no type for `.tsundoku` or
 * `.cbz`, and the page tells by what is inside. Only Uris cross, each read by
 * the WebView as the page asks, in slices: nothing is copied into the app.
 *
 * One input waits at a time, whichever sheet it opened ([WaitingInput]).
 */
internal class FileChooser(private val activity: ComponentActivity) {
	private val input = WaitingInput<List<Uri>>()
	private var one: ActivityResultLauncher<Array<String>>? = null
	private var several: ActivityResultLauncher<Array<String>>? = null
	private var folder: ActivityResultLauncher<Uri?>? = null
	private val main = Handler(Looper.getMainLooper())

	/** A folder is walked off the main thread, which a provider's query may keep for seconds. */
	private val walker = Executors.newSingleThreadExecutor()

	/** From the activity's creation, on its thread. */
	fun start() {
		val registry = activity.activityResultRegistry
		one = registry.register("tsundoku-choose-file", ActivityResultContracts.OpenDocument()) { uri -> input.chosen(uri?.let { listOf(it) }) }
		several = registry.register("tsundoku-choose-files", ActivityResultContracts.OpenMultipleDocuments()) { uris -> input.chosen(WaitingInput.chosenOf(uris)) }
		folder = registry.register("tsundoku-choose-folder", ActivityResultContracts.OpenDocumentTree()) { tree -> if (tree == null) input.chosen(null) else walk(tree) }
	}

	/** On the main thread, as WebChromeClient calls it. */
	fun ask(callback: ValueCallback<Array<Uri>>, picking: Picking) =
		input.ask({ uris -> callback.onReceiveValue(uris?.toTypedArray()) }) {
			try {
				// The page's `accept` is not translated: a provider has no type for `.cbz`.
				val opened =
					when (picking) {
						Picking.ONE -> one?.launch(arrayOf("*/*"))
						Picking.SEVERAL -> several?.launch(arrayOf("*/*"))
						Picking.FOLDER -> folder?.launch(null)
					}
				opened != null
			} catch (_: ActivityNotFoundException) {
				Log.w(LOG, "nothing on this phone opens a file")
				false
			}
		}

	/** The tree's files, then the answer, on the main thread; nobody waiting by then is passed by. */
	private fun walk(tree: Uri) {
		try {
			walker.execute {
				val files = runCatching { filesIn(tree) }.getOrElse {
					Log.w(LOG, "a folder could not be read: ${it.javaClass.simpleName}")
					null
				}
				main.post { input.chosen(WaitingInput.chosenOf(files)) }
			}
		} catch (_: RejectedExecutionException) {
			// The activity is gone, and the page that asked with it.
		}
	}

	private fun filesIn(tree: Uri): List<Uri> {
		val resolver = activity.contentResolver
		val found =
			FolderWalk.walk(DocumentsContract.getTreeDocumentId(tree)) { parent ->
				val listing = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent)
				val columns =
					arrayOf(
						DocumentsContract.Document.COLUMN_DOCUMENT_ID,
						DocumentsContract.Document.COLUMN_MIME_TYPE,
						DocumentsContract.Document.COLUMN_DISPLAY_NAME
					)
				val rows = resolver.query(listing, columns, null, null, null) ?: throw IllegalStateException("no listing")
				rows.use {
					val children = mutableListOf<FolderWalk.Child>()
					while (it.moveToNext()) {
						val id = it.getString(0)
						if (id != null) children += FolderWalk.Child(id, it.getString(1), it.getString(2))
					}
					children
				}
			}
		if (found.unread > 0 || found.cut)
			Log.w(LOG, "a folder read in part: ${found.files.size} files, ${found.unread} folders unread, cut ${found.cut}")
		return found.files.map { DocumentsContract.buildDocumentUriUsingTree(tree, it) }
	}

	/** The page goes with the activity, and its input with the page. */
	fun close() {
		input.chosen(null)
		one?.unregister()
		several?.unregister()
		folder?.unregister()
		walker.shutdownNow()
	}

	private companion object {
		const val LOG = "TsundokuLocal"
	}
}
