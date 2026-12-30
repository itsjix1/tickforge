plugins {
    id("com.android.application")
}

/** The live site. The app shows it and contains no copy of it. */
val siteHost = "tickforge-production.up.railway.app"

android {
    namespace = "com.itsjix1.tickforge"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.itsjix1.tickforge"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"

        manifestPlaceholders["siteHost"] = siteHost
        resValue("string", "site_url", "https://$siteHost/")
        // The app vouches for the site. The site does the same in /.well-known/assetlinks.json.
        resValue(
            "string",
            "asset_statements",
            """[{\"relation\":[\"delegate_permission/common.handle_all_urls\"],""" +
                """\"target\":{\"namespace\":\"web\",\"site\":\"https://$siteHost\"}}]""",
        )
    }

    buildFeatures {
        resValues = true
    }

    buildTypes {
        release {
            // Stays unsigned here. The key and its password are never part of the build.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        warningsAsErrors = true
        // Versions are raised on purpose, not because a new one was published.
        disable += setOf("GradleDependency", "AndroidGradlePluginVersion", "NewerVersionAvailable", "OldTargetApi")
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
}
