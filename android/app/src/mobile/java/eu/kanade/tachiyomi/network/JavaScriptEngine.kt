package eu.kanade.tachiyomi.network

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
