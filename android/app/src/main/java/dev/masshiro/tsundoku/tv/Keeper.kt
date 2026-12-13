package dev.masshiro.tsundoku.tv

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build

/**
 * At the first KEEP, and the first download on THIS PHONE, on Android 13 and
 * later: the queue's progress lives in a notification. Refused, the queue
 * works the same and nothing is drawn (KeepService.notify).
 */
fun askToNotify(activity: Activity) {
	if (Build.VERSION.SDK_INT < 33) return
	val perm = Manifest.permission.POST_NOTIFICATIONS
	if (activity.checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED) return
	activity.requestPermissions(arrayOf(perm), 0)
}

/**
 * KEEP ON PHONE as the bridge reaches it (doc/OFFLINE.md, "Kept on the
 * phone"; PairingBridge's `keep*` calls). The phone and tablet app has one
 * (`src/mobile`, PhoneKeeper.kt: the files, the copier and the foreground
 * service); the TV has none (`src/tv`: [keeperOf] answers null, and every
 * call answers as refused).
 *
 * The bridge has already asked the guard, and resolved [origin] to a known
 * computer where a call needs one; what is left here is the work.
 */
interface Keeper {
	/**
	 * KEEP ON PHONE: read the series' plan from [origin], then queue [which]
	 * (item ids, or null for ALL: the series kept whole). [server] is the name
	 * SERVERS shows for it. [done] hears "1" once queued, "" when the plan could
	 * not be read (the series hidden or gone, the computer away). Off the
	 * caller's thread.
	 */
	fun keep(origin: String, server: String, series: Long, which: Set<Long>?, done: (String) -> Unit)

	/** REMOVE FROM PHONE ([KeepQueue.remove]'s arguments); works offline. */
	fun unkeep(origin: String, series: Long?, which: Any)

	/** `keepState(origin)`: [KeepQueue.stateJson]. */
	fun state(origin: String): String

	/** `keepList()`: [KeepQueue.listJson]. */
	fun list(): String

	/** pause, resume, retry, data, stop; [series] null for every series. */
	fun control(action: String, origin: String, series: Long?)

	fun settings(): String

	fun set(name: String, value: String)

	/**
	 * Ask each of [origins] which kept series it now hides and drop those;
	 * when [deep], read the plans of the rest too (new items for a series
	 * kept whole, newer copies). A page asks the shallow one after every
	 * screen, which is one request a computer; ON THIS PHONE and opening the
	 * app ask the deep one. [done] hears how many series went.
	 */
	fun sweep(origins: List<String>, deep: Boolean, done: (String) -> Unit)

	/** The app came to the front: the queue goes on if it has work (a restart, the 6 h limit). */
	fun wake()

	/** What THIS PHONE's own downloaded chapters weigh: its library's row counts them, and its page cannot. */
	fun localBytes(): Long
}
