package eu.kanade.tachiyomi

/** Spike (c1190): the host's name and version, as extensions may read them. */
class BuildConfig {
	companion object {
		const val VERSION_NAME = "tsundoku"
		val VERSION_CODE = dev.masshiro.tsundoku.tv.BuildConfig.VERSION_CODE
	}
}
