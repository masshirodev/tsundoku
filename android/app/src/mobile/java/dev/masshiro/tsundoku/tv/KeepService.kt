package dev.masshiro.tsundoku.tv

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.text.format.Formatter
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat

/**
 * The copy's foreground service (doc/OFFLINE.md, "Kept on the phone"): it
 * keeps the process, and so [PhoneKeeper]'s queue, alive while the app is
 * closed, and draws the queue as Android's ongoing notification with PAUSE
 * and OPEN. When the queue ends, the ongoing notification goes and a quiet
 * one says what was kept, or how many did not copy.
 *
 * Its type is `dataSync`, and Android 15 (targetSdk 35 and on) bounds it,
 * as doc/OFFLINE.md says with the sources:
 *
 * - **Six hours in 24**, shared by every `dataSync` service of the app and
 *   given back when the app comes to the front. At the limit Android calls
 *   [onTimeout] and the service must stop within seconds or the app is
 *   killed with "A foreground service of type dataSync did not stop within
 *   its timeout". It stops, and the queue waits for the app to be opened.
 * - **Never from BOOT_COMPLETED**: a boot receiver starting it throws
 *   ForegroundServiceStartNotAllowedException. So a restart does not resume
 *   the copy by itself; [KeepBoot] only says what waits, and the queue goes
 *   on when the app is next opened ([PhoneKeeper.wake]).
 *
 * It is started only from the app in front (a KEEP press, the app opened),
 * which Android 12's background-start rules require too.
 */
class KeepService : Service() {
	private val keeper get() = PhoneKeeper.of(this)

	override fun onBind(intent: Intent?): IBinder? = null

	override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
		channels(this)
		ServiceCompat.startForeground(
			this,
			ONGOING_ID,
			ongoing(),
			if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
		)
		keeper.service = this
		// The loop may have ended before the service came up: then it goes at once.
		if (!keeper.isRunning) finish()
		return START_NOT_STICKY
	}

	/** The queue moved: the notification follows. */
	fun refresh() {
		notify(this, ONGOING_ID, ongoing())
	}

	/** The loop ended: the ongoing notification goes, and a quiet one says how it ended. */
	fun finish() {
		val s = keeper.summary()
		if (keeper.service === this) keeper.service = null
		ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
		ended(s)?.let { notify(this, ENDED_ID, it) }
		stopSelf()
	}

	override fun onTimeout(startId: Int) {
		stopForTimeout()
	}

	override fun onTimeout(startId: Int, fgsType: Int) {
		stopForTimeout()
	}

	private fun stopForTimeout() {
		keeper.timedOut()
		if (keeper.service === this) keeper.service = null
		ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
		stopSelf()
	}

	override fun onDestroy() {
		if (keeper.service === this) keeper.service = null
		super.onDestroy()
	}

	private fun ongoing(): android.app.Notification {
		val s = keeper.summary()
		val size = { b: Long -> Formatter.formatShortFileSize(this, b) }
		val title =
			when (s.waiting) {
				KeepQueue.WAIT_WIFI -> getString(R.string.keep_waiting_wifi, s.left)
				KeepQueue.WAIT_OFFLINE -> getString(R.string.keep_waiting_network, s.left)
				KeepQueue.WAIT_LIMIT, KeepQueue.WAIT_FULL -> resources.getQuantityString(R.plurals.keep_waiting_room, s.left, s.left)
				KeepQueue.WAIT_PAUSED -> getString(R.string.keep_paused, s.left)
				else -> getString(R.string.keep_keeping, s.done, s.items.coerceAtLeast(s.done))
			}
		val on = if (s.network == KeepQueue.NET_WIFI) R.string.keep_on_wifi else R.string.keep_on_data
		val text =
			resources.getQuantityString(R.plurals.keep_series, s.series, s.series) + " · " +
				getString(R.string.keep_of, size(s.doneBytes), size(s.bytes)) + " · " + getString(on)
		val max = 1000
		val at = if (s.bytes > 0) ((s.doneBytes * max) / s.bytes).toInt().coerceIn(0, max) else 0
		return NotificationCompat.Builder(this, CHANNEL_ONGOING)
			.setSmallIcon(android.R.drawable.stat_sys_download)
			.setContentTitle(title)
			.setContentText(text)
			.setOngoing(true)
			.setOnlyAlertOnce(true)
			.setSilent(true)
			.setProgress(max, at, s.bytes <= 0)
			.setContentIntent(open(this))
			.addAction(0, getString(R.string.keep_pause), action(this, KeepActions.PAUSE))
			.addAction(0, getString(R.string.keep_open), open(this))
			.setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
			.build()
	}

	/** Kept 40, or 2 didn't copy; nothing when nothing was copied and nothing failed (a pause, an empty queue). */
	private fun ended(s: PhoneKeeper.Summary): android.app.Notification? {
		val b = NotificationCompat.Builder(this, CHANNEL_ENDED).setSmallIcon(android.R.drawable.stat_sys_download_done)
			.setContentIntent(open(this))
			.setAutoCancel(true)
		return when {
			s.failed > 0 ->
				b.setContentTitle(resources.getQuantityString(R.plurals.keep_failed, s.failed, s.failed))
					.addAction(0, getString(R.string.keep_try_again), action(this, KeepActions.RETRY))
					.addAction(0, getString(R.string.keep_open), open(this))
					.build()
			s.left == 0 && s.done > 0 ->
				b.setContentTitle(resources.getQuantityString(R.plurals.keep_kept, s.done, s.done)).build()
			else -> null
		}
	}

	companion object {
		private const val CHANNEL_ONGOING = "keep"
		private const val CHANNEL_ENDED = "keep-done"
		private const val ONGOING_ID = 4101
		private const val ENDED_ID = 4102
		const val BOOT_ID = 4103

		fun channels(context: Context) {
			val nm = context.getSystemService(NotificationManager::class.java) ?: return
			nm.createNotificationChannel(
				NotificationChannel(CHANNEL_ONGOING, context.getString(R.string.keep_channel), NotificationManager.IMPORTANCE_LOW)
			)
			nm.createNotificationChannel(
				NotificationChannel(CHANNEL_ENDED, context.getString(R.string.keep_channel_done), NotificationManager.IMPORTANCE_LOW)
			)
		}

		/** A notification, where Android 13's permission allows one; without it, nothing is drawn and nothing breaks. */
		fun notify(context: Context, id: Int, n: android.app.Notification) {
			if (Build.VERSION.SDK_INT >= 33 &&
				context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
			) return
			runCatching { NotificationManagerCompat.from(context).notify(id, n) }
		}

		fun open(context: Context): PendingIntent =
			PendingIntent.getActivity(
				context,
				0,
				Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
				PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
			)

		fun action(context: Context, what: String): PendingIntent =
			PendingIntent.getBroadcast(
				context,
				what.hashCode(),
				Intent(context, KeepActions::class.java).setAction(what),
				PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
			)

		/** After a restart: what waits, said once, quietly. Never a service start (Android 15 forbids it from boot). */
		fun boot(context: Context, waiting: Int) {
			channels(context)
			val n =
				NotificationCompat.Builder(context, CHANNEL_ENDED)
					.setSmallIcon(android.R.drawable.stat_sys_download)
					.setContentTitle(context.resources.getQuantityString(R.plurals.keep_boot, waiting, waiting))
					.setContentText(context.getString(R.string.keep_boot_text))
					.setContentIntent(open(context))
					.setAutoCancel(true)
					.build()
			notify(context, BOOT_ID, n)
		}
	}
}

/** The notification's PAUSE and TRY AGAIN. */
class KeepActions : BroadcastReceiver() {
	override fun onReceive(context: Context, intent: Intent) {
		val keeper = PhoneKeeper.of(context)
		when (intent.action) {
			PAUSE -> keeper.control("pause", "", null)
			RETRY -> keeper.control("retry", "", null)
		}
	}

	companion object {
		const val PAUSE = "dev.masshiro.tsundoku.keep.PAUSE"
		const val RETRY = "dev.masshiro.tsundoku.keep.RETRY"
	}
}

/**
 * After a restart, the queue does not resume by itself: Android 15 refuses a
 * `dataSync` service started from BOOT_COMPLETED. This only reads the saved
 * queue and, when work waits that no PAUSE holds, says so; the copy goes on
 * when the app is opened.
 */
class KeepBoot : BroadcastReceiver() {
	override fun onReceive(context: Context, intent: Intent) {
		if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
		val saved = java.io.File(java.io.File(context.filesDir, "kept"), "keep.json")
		val waiting = KeepQueue.fromJson(runCatching { saved.readText() }.getOrNull()).unpausedWork()
		if (waiting > 0) KeepService.boot(context, waiting)
	}
}
