package dev.masshiro.tsundoku.tv

/**
 * A keeper that records what the bridge asked of it, for the bridge's tests:
 * the queue itself is KeepQueueTest's. `keep` and `keepSweep` answer at once,
 * as a keeper with nothing to wait on would.
 */
class FakeKeeper(private val log: MutableList<String>) : Keeper {
	override fun keep(origin: String, server: String, series: Long, which: Set<Long>?, done: (String) -> Unit) {
		log += "keep $origin $server $series ${which ?: "all"}"
		done("1")
	}

	override fun unkeep(origin: String, series: Long?, which: Any) {
		log += "unkeep $origin $series $which"
	}

	override fun state(origin: String) = """{"origin":"$origin"}"""

	override fun list() = """{"series":[]}"""

	override fun control(action: String, origin: String, series: Long?) {
		log += "control $action $origin $series"
	}

	override fun settings() = """{"limit":0,"data":"no"}"""

	override fun set(name: String, value: String) {
		log += "set $name $value"
	}

	override fun sweep(origins: List<String>, deep: Boolean, done: (String) -> Unit) {
		log += "sweep $origins" + if (deep) " deep" else ""
		done("0")
	}

	override fun wake() {
		log += "wake"
	}

	override fun localBytes() = 5_000L
}
