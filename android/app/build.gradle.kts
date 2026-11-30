plugins {
	id("com.android.application")
	id("org.jetbrains.kotlin.android")
}

/**
 * Release signing is a keystore that outlives this machine, so it is never in
 * the repository: the four names below are the contract, and doc/ANDROID.md has
 * the steps to make one. Without them there is no release signing, and
 * ops/release/tv-apk.sh builds a debug-signed APK called `-debug` instead.
 */
fun env(name: String): String? = System.getenv(name)?.takeIf { it.isNotBlank() }

val keystore = env("TSUNDOKU_TV_KEYSTORE")?.let(::file)
val keystorePassword = env("TSUNDOKU_TV_KEYSTORE_PASSWORD")
// Not named keyAlias / keyPassword: inside create("release") {} those names
// are the SigningConfig's own (empty) properties, and would shadow these.
val tvKeyAlias = env("TSUNDOKU_TV_KEY_ALIAS")
val tvKeyPassword = env("TSUNDOKU_TV_KEY_PASSWORD")
val canSign =
	keystore != null && keystore.isFile && keystorePassword != null && tvKeyAlias != null && tvKeyPassword != null

/** The release's date version, when the release script passes one. */
val tvVersion: String =
	(project.findProperty("versionName") as String?) ?: env("TSUNDOKU_TV_VERSION") ?: "1.0.0"

/**
 * Android's versionCode from the date version, YYYYMMDDNN, so every release is
 * newer to the installer than the one before and an update installs over it
 *. `Versions.code` in the app is the same rule; VersionsTest pins the
 * two together. A name that is no date version is 1, as every build was.
 */
fun versionCodeOf(name: String): Int {
	val m = Regex("^(\\d{4})\\.(\\d{2})\\.(\\d{2})(?:\\.(\\d+))?").find(name) ?: return 1
	val (y, mo, d, n) = m.destructured
	return y.toInt() * 1_000_000 + mo.toInt() * 10_000 + d.toInt() * 100 + n.ifEmpty { "0" }.toInt().coerceAtMost(99)
}

android {
	namespace = "dev.masshiro.tsundoku.tv"
	compileSdk = 36

	defaultConfig {
		// Old TV boxes: nothing here needs more (OnBackPressedDispatcher is in
		// androidx.activity and works down to 21). See doc/ANDROID.md.
		minSdk = 23
		targetSdk = 36
		versionCode = versionCodeOf(tvVersion)
		versionName = tvVersion
		// Where releases are published (doc/UPDATES.md): the same host every
		// installed computer checks. An environment value is for a test host.
		buildConfigField(
			"String",
			"UPDATES_URL",
			"\"" + (env("TSUNDOKU_UPDATES_URL") ?: "https://dl.tsundoku.masshiro.pro") + "\""
		)
	}

	/*
	 * Two apps from one project (doc/ANDROID.md): the TV's, and the
	 * phone and tablet one. Every line of pairing is shared (src/main); what
	 * differs is decided by Form.kt from FORM, and the little that is
	 * manifest or theme lives in src/tv and src/mobile. The Kotlin package
	 * and the namespace stay dev.masshiro.tsundoku.tv for both: renaming them
	 * would move every file for no behaviour, and the application id is what
	 * Android installs by.
	 */
	flavorDimensions += "form"
	productFlavors {
		create("tv") {
			dimension = "form"
			applicationId = "dev.masshiro.tsundoku.tv"
			buildConfigField("String", "FORM", "\"tv\"")
		}
		create("mobile") {
			dimension = "form"
			applicationId = "dev.masshiro.tsundoku.app"
			// Spike (c1190): Mihon's floor. Below 24, D8 rewrites the host's
			// interface default methods into helper classes, and an extension
			// compiled against the real interfaces (kotlinx.serialization's
			// GeneratedSerializer) fails with AbstractMethodError.
			minSdk = 26
			buildConfigField("String", "FORM", "\"mobile\"")
		}
	}

	signingConfigs {
		if (canSign) {
			create("release") {
				storeFile = keystore
				storePassword = keystorePassword
				keyAlias = tvKeyAlias
				keyPassword = tvKeyPassword
			}
		}
	}

	buildTypes {
		// Spike (c1190): a debug build installs beside the released app (same
		// application id, another signature) instead of refusing to.
		debug {
			applicationIdSuffix = ".spike"
		}
		release {
			isMinifyEnabled = false
			proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
			signingConfig = if (canSign) signingConfigs.getByName("release") else null
		}
	}

	buildFeatures {
		buildConfig = true
	}

	// aapt's default pattern drops every folder starting with `_` (`<dir>_*`),
	// which is SvelteKit's whole `_app/`. The rest of the default stays.
	androidResources {
		ignoreAssetsPattern = "!.svn:!.git:!.ds_store:!*.scc:.*:!CVS:!thumbs.db:!picasa.ini:!*~"
	}

	compileOptions {
		sourceCompatibility = JavaVersion.VERSION_17
		targetCompatibility = JavaVersion.VERSION_17
	}

	testOptions {
		unitTests.isReturnDefaultValues = true
	}
}

/*
 * Spike (c1190, doc/ANDROID-EDITION.md): the web edition's build
 * (`yarn run build:web`, in build-web/ beside this project) carried in the
 * phone app's assets under web/, for LocalActivity to serve.
 */
val webAssets = layout.buildDirectory.dir("generated/webAssets")
val syncWebAssets by tasks.registering(Sync::class) {
	from(rootProject.file("../build-web"))
	into(webAssets.map { it.dir("web") })
}
android.sourceSets.getByName("mobile").assets.srcDir(webAssets)

/*
 * Spike (c1190): extension APKs carried in the assets for a device no adb
 * can reach, from the folder TSUNDOKU_SPIKE_EXTENSIONS names (outside the
 * repository: they are other people's builds and are never committed).
 * Without it, the build carries none.
 */
val spikeExtensions = layout.buildDirectory.dir("generated/spikeExtensions")
val syncSpikeExtensions by tasks.registering(Sync::class) {
	env("TSUNDOKU_SPIKE_EXTENSIONS")?.let { from(it) { include("*.apk") } }
	into(spikeExtensions.map { it.dir("extensions") })
}
android.sourceSets.getByName("mobile").assets.srcDir(spikeExtensions)

/*
 * Spike (c1190): Mihon's and Aniyomi's source API, as tsundoku-engine
 * carries it (eu.kanade.tachiyomi), compiled against the real android.jar.
 * Taken unchanged from the engine's checkout beside this one, except the
 * six files that are the desktop's own: the network client (FlareSolverr,
 * a temp-folder cache), the JavaScript engine (QuickJS on the JVM), the
 * Cloudflare interceptor, the User-Agent interceptor (the client's wins on
 * the desktop, the extension's on Android, as in Mihon), the Injekt module,
 * and BuildConfig (which names the server's). The app has its own of each
 * (src/mobile/java/eu/kanade/tachiyomi). Whether the rest compiles
 * unchanged is what this answers: doc/ANDROID-EDITION.md, "Why the engine
 * is native".
 */
val hostSources = layout.buildDirectory.dir("generated/hostSources")
val syncHostSources by tasks.registering(Sync::class) {
	from(rootProject.file("../../../tsundoku-engine/server/src/main/kotlin")) {
		include("eu/**")
		exclude(
			"eu/kanade/tachiyomi/AppModule.kt",
			"eu/kanade/tachiyomi/BuildConfig.kt",
			"eu/kanade/tachiyomi/network/NetworkHelper.kt",
			"eu/kanade/tachiyomi/network/JavaScriptEngine.kt",
			"eu/kanade/tachiyomi/network/interceptor/CloudflareInterceptor.kt",
			"eu/kanade/tachiyomi/network/interceptor/UserAgentInterceptor.kt"
		)
	}
	into(hostSources)
}
android.sourceSets.getByName("mobile").kotlin.srcDir(hostSources)
tasks.named("preBuild") { dependsOn(syncWebAssets, syncHostSources, syncSpikeExtensions) }

kotlin {
	compilerOptions {
		jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
	}
}

dependencies {
	// ComponentActivity, and the OnBackPressedDispatcher BACK goes through
	// (the deprecated onBackPressed override is not an option at targetSdk 36).
	implementation("androidx.activity:activity:1.11.0")
	// WindowInsetsControllerCompat, for hiding the system UI around the page.
	implementation("androidx.core:core-ktx:1.17.0")
	// ed25519 for latest.json's signature: Android 6 has none of its own.
	implementation("net.i2p.crypto:eddsa:0.3.0")
	// WebViewAssetLoader: the app's own page is served at an https
	// origin a message listener's origin rule can name, not from file://.
	implementation("androidx.webkit:webkit:1.14.0")
	// Spike (c1190): what Mihon extensions expect their host to provide.
	// Versions are tsundoku-engine's (gradle/libs.versions.toml).
	"mobileImplementation"("com.squareup.okhttp3:okhttp:5.3.2")
	"mobileImplementation"("com.squareup.okhttp3:logging-interceptor:5.3.2")
	"mobileImplementation"("com.squareup.okhttp3:okhttp-dnsoverhttps:5.3.2")
	"mobileImplementation"("com.squareup.okhttp3:okhttp-brotli:5.3.2")
	"mobileImplementation"("com.squareup.okhttp3:okhttp-zstd:5.3.2")
	"mobileImplementation"("org.jsoup:jsoup:1.21.2")
	"mobileImplementation"("io.reactivex:rxjava:1.3.8")
	"mobileImplementation"("com.github.null2264.injekt:injekt-core:4135455a2a")
	"mobileImplementation"("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
	"mobileImplementation"("org.jetbrains.kotlinx:kotlinx-serialization-json-okio:1.9.0")
	"mobileImplementation"("org.jetbrains.kotlinx:kotlinx-serialization-protobuf:1.9.0")
	"mobileImplementation"("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
	"mobileImplementation"("androidx.preference:preference-ktx:1.2.1")
	"mobileImplementation"("com.fasterxml.jackson.core:jackson-annotations:2.18.3")
	// QuickJS, as Mihon ships it: extensions call it directly, and
	// JavaScriptEngine runs on it.
	"mobileImplementation"("app.cash.quickjs:quickjs-android:0.9.2")
	// Aniyomi's extension-run HttpServer.
	"mobileImplementation"("org.nanohttpd:nanohttpd:2.3.1")
	testImplementation("junit:junit:4.13.2")
	// org.json for real in the JVM tests: android.jar's stubs return nothing.
	testImplementation("org.json:json:20240303")
}
