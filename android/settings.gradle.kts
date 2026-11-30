// The one project: the app. Versions are AGP 8.13 / Gradle 8.14
// (doc/ANDROID.md).
pluginManagement {
	repositories {
		google()
		mavenCentral()
		gradlePluginPortal()
	}
}

dependencyResolutionManagement {
	repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
	repositories {
		google()
		mavenCentral()
		// Spike (c1190): Injekt, which Mihon extensions look their host's
		// services up in, is published from JitPack only.
		maven("https://jitpack.io")
	}
}

rootProject.name = "tsundoku-android"
include(":app")
