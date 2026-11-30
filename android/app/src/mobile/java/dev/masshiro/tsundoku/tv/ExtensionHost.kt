package dev.masshiro.tsundoku.tv

import android.app.Application
import android.content.pm.PackageManager
import android.os.SystemClock
import dalvik.system.PathClassLoader
import eu.kanade.tachiyomi.AppModule
import eu.kanade.tachiyomi.animesource.AnimeSource
import eu.kanade.tachiyomi.animesource.AnimeSourceFactory
import eu.kanade.tachiyomi.source.CatalogueSource
import eu.kanade.tachiyomi.source.Source
import eu.kanade.tachiyomi.source.SourceFactory
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import uy.kohesive.injekt.Injekt
import java.io.File

/**
 * Spike (c1190, doc/ANDROID-EDITION.md): Mihon extensions loaded the way
 * Mihon loads a private one: the APK kept in the app's own storage, its
 * classes read by a class loader, with no dex2jar and no AndroidCompat. The
 * APKs are the ones in `files/extensions/`, put there by hand for the spike:
 * copied in from the app's external folder
 * (`Android/data/dev.masshiro.tsundoku.app.spike/files/extensions/`), where
 * `adb push` can reach without `run-as`. Never loaded from there: a folder
 * other apps may write is no place to load code from. A build made with
 * TSUNDOKU_SPIKE_EXTENSIONS carries APKs in its assets too
 * (`extensions/`), for a device no adb can reach; they are copied in the
 * same way.
 */
object ExtensionHost {
	private const val MANGA = "tachiyomi.extension"
	private const val ANIME = "tachiyomi.animeextension"

	@Volatile private var started = false

	@Synchronized
	fun start(app: Application) {
		if (started) return
		Injekt.importModule(AppModule(app))
		started = true
	}

	class Loaded(val pkg: String, val sources: List<Any>, val loadMs: Long)

	fun load(app: Application, apk: File): Loaded {
		val began = SystemClock.elapsedRealtime()
		// Android 14 refuses to load code from a file its app can still write.
		apk.setReadOnly()
		val info = app.packageManager.getPackageArchiveInfo(apk.path, PackageManager.GET_META_DATA)
			?: error("not an APK: ${apk.name}")
		val meta = info.applicationInfo?.metaData ?: error("no metadata in ${info.packageName}")
		val names = (meta.getString("$MANGA.class") ?: meta.getString("$ANIME.class"))
			?: error("no source class in ${info.packageName}")
		val loader = PathClassLoader(apk.path, app.classLoader)
		val sources = names.split(';').map { it.trim() }.filter { it.isNotEmpty() }.flatMap { name ->
			val full = if (name.startsWith('.')) info.packageName + name else name
			when (val made = Class.forName(full, false, loader).getDeclaredConstructor().newInstance()) {
				is Source -> listOf(made)
				is SourceFactory -> made.createSources()
				is AnimeSource -> listOf(made)
				is AnimeSourceFactory -> made.createSources()
				else -> error("unknown source class ${made.javaClass.name}")
			}
		}
		return Loaded(info.packageName, sources, SystemClock.elapsedRealtime() - began)
	}

	/**
	 * Every kept APK's popular list, page 1: what the spike's bridge call
	 * answers. Counts and times only, so nothing of a real source's catalogue
	 * is logged.
	 */
	fun popular(app: Application): String {
		start(app)
		val out = JSONArray()
		val dir = File(app.filesDir, "extensions").apply { mkdirs() }
		app.getExternalFilesDir("extensions")?.listFiles { f -> f.name.endsWith(".apk") }?.forEach { given ->
			val kept = File(dir, given.name)
			if (!kept.exists()) given.copyTo(kept)
		}
		app.assets.list("extensions").orEmpty().filter { it.endsWith(".apk") }.forEach { name ->
			val kept = File(dir, name)
			if (!kept.exists()) app.assets.open("extensions/$name").use { input -> kept.outputStream().use(input::copyTo) }
		}
		for (apk in dir.listFiles { f -> f.name.endsWith(".apk") }.orEmpty().sortedBy { it.name }) {
			val row = JSONObject().put("apk", apk.name.take(12))
			try {
				val loaded = load(app, apk)
				row.put("pkg", loaded.pkg).put("sources", loaded.sources.size).put("loadMs", loaded.loadMs)
				val catalogue = loaded.sources.filterIsInstance<CatalogueSource>().firstOrNull()
				if (catalogue != null) {
					val began = SystemClock.elapsedRealtime()
					val page = runBlocking { catalogue.getPopularManga(1) }
					row.put("lang", catalogue.lang)
						.put("popular", page.mangas.size)
						.put("withCover", page.mangas.count { !it.thumbnail_url.isNullOrEmpty() })
						.put("hasNext", page.hasNextPage)
						.put("popularMs", SystemClock.elapsedRealtime() - began)
					// One series further: its chapters, then the pages of one.
					page.mangas.firstOrNull()?.let { manga ->
						try {
							var t = SystemClock.elapsedRealtime()
							// tachiyomix 1.6: chapters come through getMangaUpdate, as
						// tsundoku-engine's MihonInvoker asks for them.
						val chapters = runBlocking {
							catalogue.getMangaUpdate(manga, emptyList(), fetchDetails = false, fetchChapters = true).chapters
						}
							row.put("chapters", chapters.size).put("chaptersMs", SystemClock.elapsedRealtime() - t)
							chapters.lastOrNull()?.let { chapter ->
								t = SystemClock.elapsedRealtime()
								val pages = runBlocking { catalogue.getPageList(chapter) }
								row.put("pages", pages.size).put("pagesMs", SystemClock.elapsedRealtime() - t)
							}
						} catch (e: Throwable) {
							row.put("seriesError", "${e.javaClass.simpleName}: ${e.message}".take(300))
						}
					}
				}
			} catch (e: Throwable) {
				row.put("error", "${e.javaClass.simpleName}: ${e.message}".take(300))
			}
			out.put(row)
		}
		return out.toString()
	}
}
