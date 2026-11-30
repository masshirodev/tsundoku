package eu.kanade.tachiyomi.network

/*
 * Copyright (C) Contributors to the Suwayomi project
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Adapted from tsundoku-engine's file of the same name for Android.
 */

import android.content.Context
import app.cash.quickjs.QuickJs
import eu.kanade.tachiyomi.util.lang.withIOContext

/**
 * Spike (c1190): extensions-lib 1.4's JavaScript evaluator, on Mihon's
 * QuickJS for Android rather than the desktop engine's QuickJS on the JVM.
 */
class JavaScriptEngine(@Suppress("UNUSED_PARAMETER") context: Context) {
	@Suppress("UNUSED", "UNCHECKED_CAST")
	suspend fun <T> evaluate(script: String): T =
		withIOContext { QuickJs.create().use { it.evaluate(script) as T } }
}
