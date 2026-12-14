package dev.masshiro.tsundoku.tv

import android.net.Uri
import android.webkit.ValueCallback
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
	 * A page's file input was pressed, LOCAL's or a paired computer's. True when
	 * [callback] will be answered; false leaves the press doing nothing, as on the
	 * TV, which has no LocalLibrary at all.
	 */
	fun chooseFile(callback: ValueCallback<Array<Uri>>, several: Boolean): Boolean

	/** The activity is going. */
	fun close()
}

/** Whether [url] is a page of LOCAL's, for a device with a LOCAL. */
fun LocalLibrary?.owns(url: Uri): Boolean {
	val local = this ?: return false
	return Address.originOf(url.toString()) == local.origin
}
