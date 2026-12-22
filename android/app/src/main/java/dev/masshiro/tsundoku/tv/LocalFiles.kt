package dev.masshiro.tsundoku.tv

import java.io.File
import java.io.RandomAccessFile

/**
 * The chapters THIS PHONE downloaded for itself (doc/OFFLINE.md, "Downloaded on
 * this phone"): real files under [root], `<source>/<series>/<chapter>.cbz`, the
 * names the server writes on a computer, so its importer reads them the same.
 *
 * Every path comes from LOCAL's page, whose library names series and chapters as
 * their sites do, so it is foreign input: it has to be three plain names, and
 * what it leads to has to be inside [root] once every link is followed. Only a
 * chapter's file is ever read, written or removed through here.
 *
 * Nothing but java.io, so LocalFilesTest holds it on the JVM.
 */
class LocalFiles(private val root: File) {
	class Entry(val path: String, val bytes: Long, val at: Long)

	/** The file at [path], whether it is there or not; null for a path LOCAL may not name. */
	fun at(path: String): File? {
		if (!safe(path)) return null
		val file = File(root, path)
		val real = root.canonicalFile
		return file.takeIf { file.canonicalFile.startsWith(real) && file.canonicalFile != real }
	}

	/** Where [path] is written until it is whole. */
	fun part(path: String): File? = at(path)?.let { File(it.parentFile, it.name + PART) }

	/**
	 * Every whole chapter, by its path. A link is not one, and neither is a file of
	 * 0 bytes: what a power cut can leave of one whose write never reached the disk.
	 */
	fun list(): List<Entry> {
		val out = mutableListOf<Entry>()
		for (source in folders(root))
			for (series in folders(source))
				for (f in series.listFiles().orEmpty()) {
					val path = "${source.name}/${series.name}/${f.name}"
					if (f.isFile && f.length() > 0 && safe(path) && at(path) != null) out += Entry(path, f.length(), f.lastModified())
				}
		return out
	}

	fun bytes(): Long = list().sumOf { it.bytes }

	/** The bytes of [path] from [start] to before [end], fewer at its end; null when there is no such file. */
	fun read(path: String, start: Long, end: Long): ByteArray? {
		val file = at(path)?.takeIf { it.isFile } ?: return null
		if (start < 0 || end < start) return null
		RandomAccessFile(file, "r").use { f ->
			val n = (minOf(end, f.length()) - start).coerceIn(0, MOST)
			val out = ByteArray(n.toInt())
			f.seek(start)
			f.readFully(out)
			return out
		}
	}

	/** Takes [path] off the phone, and the folders it leaves empty. Answers what it weighed; 0 when it was not there. */
	fun remove(path: String): Long {
		val file = at(path)?.takeIf { it.isFile } ?: return 0
		val bytes = file.length()
		if (!file.delete()) return 0
		file.parentFile?.let { series -> if (series.delete()) series.parentFile?.delete() }
		return bytes
	}

	/**
	 * At start: what was being written when the process ended, whose item is still
	 * in line, and a chapter of 0 bytes, which is not one ([list]): the next fetch
	 * of it writes it afresh.
	 */
	fun tidy() {
		for (source in folders(root))
			for (series in folders(source)) {
				for (f in series.listFiles().orEmpty())
					if (f.name.endsWith(PART) || (f.name.endsWith(CHAPTER) && f.isFile && f.length() == 0L)) f.delete()
				if (series.delete()) source.delete()
			}
	}

	private fun folders(of: File): List<File> =
		of.listFiles().orEmpty().filter { it.isDirectory && it.canonicalFile == File(of.canonicalFile, it.name) }

	companion object {
		const val PART = ".part"

		/** The most one answer carries: a page is read whole, and none is larger (client.ts, MAX_PAGE_BYTES). */
		private const val MOST = 64L * 1024 * 1024

		private const val CHAPTER = ".cbz"

		/** A name on Android's disks: 255 bytes, less [PART]. */
		private const val NAME_BYTES = 250

		/** `<source>/<series>/<chapter>.cbz`: three names, none of them a way out. */
		fun safe(path: String): Boolean {
			val names = path.split('/')
			return names.size == 3 && names.all(::plain) && names[2].endsWith(CHAPTER) && names[2].length > CHAPTER.length
		}

		private fun plain(name: String): Boolean =
			name.isNotEmpty() && name != "." && name != ".." && name.toByteArray().size <= NAME_BYTES &&
				name.none { it == '\\' || it.code < 0x20 || it.code == 0x7f }
	}
}
