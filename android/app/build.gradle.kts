plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.serialization") version "1.9.24"
}

android {
    namespace = "com.synthnetgo"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.synthnetgo"
        minSdk = 26
        targetSdk = 34
        versionCode = 24
        versionName = "0.0.24"
    }

    // The signing key and passwords come from GitHub Actions secrets in CI.
    // Local builds without these variables use the normal debug signing key.
    val sharedKeyStore = System.getenv("ANDROID_KEYSTORE_FILE")?.takeIf { it.isNotBlank() }
    val sharedStorePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
    val sharedKeyAlias = System.getenv("ANDROID_KEY_ALIAS")
    val sharedKeyPassword = System.getenv("ANDROID_KEY_PASSWORD")
    val hasSharedSigning = sharedKeyStore != null && !sharedStorePassword.isNullOrEmpty() &&
        !sharedKeyAlias.isNullOrEmpty() && !sharedKeyPassword.isNullOrEmpty()

    signingConfigs {
        if (hasSharedSigning) {
            create("shared") {
                storeFile = file(sharedKeyStore!!)
                storePassword = sharedStorePassword
                keyAlias = sharedKeyAlias
                keyPassword = sharedKeyPassword
            }
        }
    }

    buildTypes {
        debug {
            if (hasSharedSigning) signingConfig = signingConfigs.getByName("shared")
        }
        release {
            if (hasSharedSigning) signingConfig = signingConfigs.getByName("shared")
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    composeOptions {
        kotlinCompilerExtensionVersion = "1.5.14"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.2")
    implementation("androidx.activity:activity-compose:1.9.0")
    implementation(platform("androidx.compose:compose-bom:2024.06.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.navigation:navigation-compose:2.7.7")
    implementation("io.ktor:ktor-server-core:2.3.13")
    implementation("io.ktor:ktor-server-cio:2.3.13")
    implementation("io.ktor:ktor-server-content-negotiation:2.3.13")
    implementation("io.ktor:ktor-serialization-kotlinx-json:2.3.13")
    implementation("org.slf4j:slf4j-android:1.7.36")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.6.3")
    implementation("androidx.room:room-runtime:2.6.1")
    implementation("androidx.room:room-ktx:2.6.1")
    debugImplementation("androidx.compose.ui:ui-tooling")
}