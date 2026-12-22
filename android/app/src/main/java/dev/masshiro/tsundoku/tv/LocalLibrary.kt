package dev.masshiro.tsundoku.tv

import android.net.Uri
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.webkit.WebResourceResponse
import android.webkit.WebView

/**
 * LOCAL, THIS PHONE on screen (doc/ANDROID.md, "This phone's own library";
 * doc/ANDROID-EDITION.md): the web edition's build, served by the app at an
 * origin of its own, with the app's HTTP client as its fetcher and the app's
 * own engine behind its ENGINE_URL. What MainActivity needs of it, so the
 * activity stays one for both flavours: the phone and tablet app has one
 * (`src/mobile`, LocalHost.kt), the TV has none (`src/tv`: [localLibrary]
 * answers null, and the TV's SERVERS has no LOCAL row).
 */
interface LocalLibrary {
	/** LOCAL's origin, as Servers stores and the pages compare it. */
	val origin: String

	/** The answer for a request at LOCAL's origin, from the APK; null for any other origin. */
	fun respond(url: Uri): WebResourceResponse?

	/**
	 * Wires [web] before its first load: LOCAL's service worker served from
	 * the APK too, and the page's native calls (the engine, the fetcher),
	 * heard from LOCAL's own origin only.
	 */
	fun attach(web: WebView)

	/** LOCAL's page is loading: the engine starts, once, if it has not. */
	fun loading()

	/**
	 * LOCAL's page has loaded: a service worker kept from the build before an
	 * APK update is dropped, once, and the page loaded again on the APK's.
	 */
	fun loaded(web: WebView)

	/**
	 * A page's file input was pressed, LOCAL's or a paired computer's, asking for
	 * [picking]. True when [callback] will be answered; false leaves the press
	 * doing nothing, as on the TV, which has no LocalLibrary at all.
	 */
	fun chooseFile(callback: ValueCallback<Array<Uri>>, picking: Picking): Boolean

	/** The activity is going. */
	fun close()
}

/**
 * What a page's file input asks for (doc/ANDROID.md, "Choosing a file"): one
 * file, several (`multiple`), or a folder (`webkitdirectory`).
 */
enum class Picking {
	ONE,
	SEVERAL,
	FOLDER;

	companion object {
		/**
		 * AOSP's hidden `FileChooserParams.MODE_OPEN_FOLDER`. Not public, so its
		 * value is read from AOSP's source, and whether Chromium's WebView passes
		 * it for a `webkitdirectory` input is not known here (unchecked: the
		 * device step logs each input's mode).
		 */
		const val MODE_OPEN_FOLDER = 2

		/**
		 * The mode WebChromeClient hands `onShowFileChooser`, as what can be shown:
		 * the two public open modes, and the folder's hidden one. Anything else
		 * (MODE_SAVE, a mode a later WebView adds) is null, and the press is
		 * refused as before rather than answered with a sheet that may be wrong.
		 */
		fun of(mode: Int): Picking? =
			when (mode) {
				FileChooserParams.MODE_OPEN -> ONE
				FileChooserParams.MODE_OPEN_MULTIPLE -> SEVERAL
				MODE_OPEN_FOLDER -> FOLDER
				else -> null
			}
	}
}

/** Whether [url] is a page of LOCAL's, for a device with a LOCAL. */
fun LocalLibrary?.owns(url: Uri): Boolean {
	val local = this ?: return false
	return Address.originOf(url.toString()) == local.origin
}
