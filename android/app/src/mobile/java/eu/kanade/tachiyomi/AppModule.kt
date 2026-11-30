package eu.kanade.tachiyomi

/*
 * Copyright (C) Contributors to the Suwayomi project
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Adapted from tsundoku-engine's file of the same name for Android.
 */

import android.app.Application
import eu.kanade.tachiyomi.network.JavaScriptEngine
import eu.kanade.tachiyomi.network.NetworkHelper
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.protobuf.ProtoBuf
import uy.kohesive.injekt.api.InjektModule
import uy.kohesive.injekt.api.InjektRegistrar
import uy.kohesive.injekt.api.addSingleton
import uy.kohesive.injekt.api.addSingletonFactory

/**
 * Spike (c1190): the services Mihon's app module gives its extensions, on
 * Android. tsundoku-engine's AppModule, with the app's own NetworkHelper.
 */
class AppModule(val app: Application) : InjektModule {
	@OptIn(ExperimentalSerializationApi::class)
	override fun InjektRegistrar.registerInjectables() {
		addSingleton(app)
		addSingletonFactory { NetworkHelper(app) }
		addSingletonFactory { JavaScriptEngine(app) }
		addSingletonFactory {
			Json {
				ignoreUnknownKeys = true
				explicitNulls = false
				coerceInputValues = true
			}
		}
		addSingletonFactory<ProtoBuf> { ProtoBuf }
	}
}
