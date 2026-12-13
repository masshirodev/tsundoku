package dev.masshiro.tsundoku.tv

import androidx.activity.ComponentActivity

/**
 * The TV has no LOCAL (doc/ANDROID-EDITION.md, "The TV"): it stays a window
 * onto a computer, and its SERVERS has no THIS PHONE row.
 */
@Suppress("UNUSED_PARAMETER")
fun localLibrary(activity: ComponentActivity): LocalLibrary? = null
