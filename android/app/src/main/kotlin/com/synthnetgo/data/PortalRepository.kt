package com.synthnetgo.data

import android.content.Context
import com.synthnetgo.util.LocalStore
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File

class PortalRepository(private val context: Context) {
    private val file: File = LocalStore.file(context, "portal.json")
    private var config: PortalConfig

    init {
        if (!file.exists()) {
            LocalStore.copyAssetTree(context, "config/portal.json", file)
            // asset copy puts file at filesDir/portal.json? ensure: copyAssetTree(context, "config/portal.json", file)
        }
        config = load()
    }

    private fun load(): PortalConfig {
        val text = LocalStore.readText(file)
        return if (text != null) {
            try { LocalStore.json.decodeFromString(PortalConfig.serializer(), text) }
            catch (_: Exception) { defaultConfig() }
        } else defaultConfig()
    }

    private fun defaultConfig(): PortalConfig {
        // fall back to bundled asset content
        return try {
            context.assets.open("config/portal.json").bufferedReader().use { r ->
                LocalStore.json.decodeFromString(PortalConfig.serializer(), r.readText())
            }
        } catch (_: Exception) {
            PortalConfig()
        }
    }

    fun portal(): PortalConfig = config

    fun savePortal(updated: PortalConfig): PortalConfig {
        config = updated
        LocalStore.writeText(file, LocalStore.json.encodeToString(PortalConfig.serializer(), config))
        return config
    }

    fun patchPortal(patch: PortalPatch): PortalConfig {
        val cur = config
        val next = PortalConfig(
            brand = patch.brand?.let { b ->
                Brand(
                    name = b.name ?: cur.brand.name,
                    tagline = b.tagline ?: cur.brand.tagline,
                    logoUrl = b.logoUrl ?: cur.brand.logoUrl
                )
            } ?: cur.brand,
            payment = patch.payment?.let { p ->
                Payment(
                    method = p.method ?: cur.payment.method,
                    till = p.till ?: cur.payment.till,
                    accountName = p.accountName ?: cur.payment.accountName,
                    managedCourtney = p.managedCourtney ?: cur.payment.managedCourtney,
                    supportPhone = p.supportPhone ?: cur.payment.supportPhone,
                    instructions = p.instructions ?: cur.payment.instructions
                )
            } ?: cur.payment,
            tiers = patch.tiers ?: cur.tiers,
            theme = patch.theme ?: cur.theme,
            greeting = patch.greeting ?: cur.greeting,
            reconnect = patch.reconnect ?: cur.reconnect,
            finance = patch.finance ?: cur.finance,
            sound = patch.sound ?: cur.sound
        )
        return savePortal(next)
    }

    fun resolveTheme(): JsonElement {
        // Minimal: return manual template default; full port later.
        return buildJsonObject {
            put("template", "default")
            put("animations", true)
            put("customBackground", false)
        }
    }
}

@kotlinx.serialization.Serializable
data class PortalPatch(
    val brand: BrandPatch? = null,
    val payment: PaymentPatch? = null,
    val tiers: List<Tier>? = null,
    val theme: JsonElement? = null,
    val greeting: JsonElement? = null,
    val reconnect: JsonElement? = null,
    val finance: JsonElement? = null,
    val sound: JsonElement? = null
)

@kotlinx.serialization.Serializable
data class BrandPatch(
    val name: String? = null,
    val tagline: String? = null,
    val logoUrl: String? = null
)

@kotlinx.serialization.Serializable
data class PaymentPatch(
    val method: String? = null,
    val till: String? = null,
    val accountName: String? = null,
    val managedCourtney: Boolean? = null,
    val supportPhone: String? = null,
    val instructions: List<String>? = null
)