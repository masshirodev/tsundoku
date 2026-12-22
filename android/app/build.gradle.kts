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
		// A debug build installs beside the released app (same application id,
		// another signature) instead of refusing to. The suffix is the spike's
		// (c1190) and is kept so a device that has one keeps its library.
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
 * The web edition's build (`yarn run build:web`, in build-web/ beside this
 * project) carried in the phone app's assets under web/, which LocalHost
 * serves as THIS PHONE's library (doc/ANDROID.md, "This phone's own library").
 */
val webBuild = rootProject.file("../build-web")

/**
 * A Sync whose destination is a [DirectoryProperty], so AGP's variant API can
 * own it: `addGeneratedSourceDirectory` picks the folder and records the task
 * as the producer of that variant's sources. Kotlin's compile task then takes
 * the copied files as a tracked input, and incremental compilation compiles a
 * file the copy adds or changes. A plain `srcDir` with the copy hung on
 * `preBuild` is not tracked that way, and can leave a new class out of the APK
 * until a full rebuild (doc/ANDROID-EDITION.md).
 */
abstract class GeneratedSync : Sync() {
	@get:OutputDirectory
	abstract val outputDir: DirectoryProperty
}


/*
 * The extension engine, compiled into the phone app (c1192;
 * doc/ANDROID-EDITION.md, "Why the engine is native"). Its sources are
 * tsundoku-engine's, from a checkout of it (the Gradle property
 * tsundoku.engine.dir, by default beside this repository's): the desktop's
 * routes, dispatch, proxies and Mihon's and Aniyomi's source APIs, unchanged,
 * with the engine's Android target (android/, its doc/FORK.md, "The Android
 * target") in place of what is the desktop's own (the dex2jar loader, the
 * headless Chromium, the network client, the listener and the window).
 */
val engineDir = rootProject.file(
	(project.findProperty("tsundoku.engine.dir") as String?) ?: "../../tsundoku-engine"
)
// Without the engine the phone app has no extensions at all: say so, rather
// than compile an empty folder and fail at the first class it names.
if (!engineDir.resolve("android/src/main/kotlin").isDirectory)
	throw GradleException(
		"No tsundoku-engine checkout with its Android target at $engineDir: clone it there, " +
			"or pass -Ptsundoku.engine.dir=<path> (doc/ANDROID-EDITION.md)"
	)

/** What the phone app compiles of the engine; [GeneratedSync] copies it per variant. */
fun CopySpec.engineSources() {
	from(engineDir.resolve("server/src/main/kotlin")) {
		exclude(
			// The desktop's own: the Android target has its own of each.
			"eu/kanade/tachiyomi/App.kt",
			"eu/kanade/tachiyomi/AppModule.kt",
			"eu/kanade/tachiyomi/BuildConfig.kt",
			"eu/kanade/tachiyomi/network/NetworkHelper.kt",
			"eu/kanade/tachiyomi/network/JavaScriptEngine.kt",
			"eu/kanade/tachiyomi/network/interceptor/CloudflareInterceptor.kt",
			"eu/kanade/tachiyomi/network/interceptor/UserAgentInterceptor.kt",
			"mextensionserver/impl/MExtensionServerLoader.kt",
			"mextensionserver/impl/PreferenceAccess.kt",
			// The desktop's alone: its listener, window, start, dex2jar and Chromium.
			"mextensionserver/Main.kt",
			"mextensionserver/EmbeddedBridge.kt",
			"mextensionserver/ui/**",
			"mextensionserver/controller/MExtensionServerController.kt",
			"mextensionserver/impl/WebViewSupport.kt",
			"mextensionserver/util/BytecodeEditor.kt",
			"mextensionserver/util/PackageTools.kt"
		)
	}
	// The browser target's frames and session: the Android engine is it.
	from(engineDir.resolve("browser/src/main/kotlin")) {
		include(
			"tsundoku/browser/BrowserCalls.kt",
			"tsundoku/browser/BrowserEngine.kt",
			"tsundoku/browser/BrowserSession.kt",
			"tsundoku/browser/Frames.kt"
		)
	}
	from(engineDir.resolve("AndroidCompat/src/main/java")) {
		include("xyz/nulldev/androidcompat/webkit/WebViewIncidents.kt")
	}
	from(engineDir.resolve("android/src/main/kotlin")) {
		// The app's own of each, under src/mobile: they pass a site's browser
		// check in a WebView (doc/ANDROID.md, "A site's browser check").
		exclude(
			"eu/kanade/tachiyomi/network/NetworkHelper.kt",
			"eu/kanade/tachiyomi/network/interceptor/CloudflareInterceptor.kt"
		)
	}
}

// Both copies belong to the phone flavour alone, one task per variant: AGP
// gives each variant's generated folder its own path under build/generated/.
// The engine's Kotlin goes in as java sources, not `sources.kotlin`: the Kotlin
// plugin (2.2) compiles every .kt in the variant's java folders, but does not
// read generated folders added to `sources.kotlin`, which leave the compile
// with none of the engine's classes.
androidComponents {
	onVariants { variant ->
		if (variant.flavorName != "mobile") return@onVariants
		val name = variant.name.replaceFirstChar { it.uppercase() }
		val engine = tasks.register<GeneratedSync>("sync${name}EngineSources") {
			engineSources()
			into(outputDir)
		}
		variant.sources.java?.addGeneratedSourceDirectory(engine, GeneratedSync::outputDir)
		val web = tasks.register<GeneratedSync>("sync${name}WebAssets") {
			from(webBuild)
			into(outputDir.dir("web"))
		}
		variant.sources.assets?.addGeneratedSourceDirectory(web, GeneratedSync::outputDir)
	}
}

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
	// The engine's dispatch: its JSON and its logging (no binding on Android,
	// so a no-op, as an engine with nobody reading its log should be).
	"mobileImplementation"("com.fasterxml.jackson.core:jackson-databind:2.18.3")
	"mobileImplementation"("com.fasterxml.jackson.module:jackson-module-kotlin:2.18.3")
	"mobileImplementation"("io.github.oshai:kotlin-logging-jvm:7.0.13")
	"mobileImplementation"("org.slf4j:slf4j-api:2.0.17")
	// QuickJS, as Mihon ships it: extensions call it directly, and
	// JavaScriptEngine runs on it.
	"mobileImplementation"("app.cash.quickjs:quickjs-android:0.9.2")
	// Aniyomi's extension-run HttpServer.
	"mobileImplementation"("org.nanohttpd:nanohttpd:2.3.1")
	testImplementation("junit:junit:4.13.2")
	// org.json for real in the JVM tests: android.jar's stubs return nothing.
	testImplementation("org.json:json:20240303")
}
