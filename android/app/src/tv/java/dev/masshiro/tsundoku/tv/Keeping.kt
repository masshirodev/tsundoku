package dev.masshiro.tsundoku.tv

import android.content.Context

/**
 * The TV keeps nothing (doc/OFFLINE.md, "Kept on the phone"): it stays a
 * window onto a computer, so every `keep*` call answers as refused there.
 */
@Suppress("UNUSED_PARAMETER")
fun keeperOf(context: Context): Keeper? = null
