package dev.masshiro.tsundoku.tv

import android.content.ActivityNotFoundException
import android.net.Uri
import android.util.Log
import android.webkit.ValueCallback
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts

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
}

/**
 * The phone's own file sheet for a page's file input: OPEN A FILE's, on THIS
 * PHONE and on a paired computer's page alike, since it is the person who
 * chooses. One file, of any type: a provider has no type for `.tsundoku`, and the
 * page tells by what is inside.
 */
internal class FileChooser(private val activity: ComponentActivity) {
	private val input = WaitingInput<Uri>()
	private var sheet: ActivityResultLauncher<Array<String>>? = null

	/** From the activity's creation, on its thread. */
	fun start() {
		sheet =
			activity.activityResultRegistry.register(
				"tsundoku-choose-file",
				ActivityResultContracts.OpenDocument()
			) { uri -> input.chosen(uri) }
	}

	/** On the main thread, as WebChromeClient calls it. */
	fun ask(callback: ValueCallback<Array<Uri>>) =
		input.ask({ uri -> callback.onReceiveValue(uri?.let { arrayOf(it) }) }) {
			try {
				sheet?.launch(arrayOf("*/*")) != null
			} catch (_: ActivityNotFoundException) {
				Log.w("TsundokuLocal", "nothing on this phone opens a file")
				false
			}
		}

	/** The page goes with the activity, and its input with the page. */
	fun close() {
		input.chosen(null)
		sheet?.unregister()
	}
}
