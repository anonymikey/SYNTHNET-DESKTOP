package com.synthnetgo.data

import android.content.Context
import com.synthnetgo.util.LocalStore
import com.synthnetgo.util.arr
import com.synthnetgo.util.obj
import com.synthnetgo.util.str
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File

/**
 * Portal content (brand, payment details, tiers, theme, greeting, finance, sound, reconnect).
 * Kept as a JSON object so fields written by the admin UI are never dropped.
 */
class PortalRepository(private val context: Context) {
    private val file: File = LocalStore.file(context, "portal.json")
    @Volatile
    private var root: JsonObject = JsonObject(emptyMap())

    init {
        if (!file.exists()) {
            try { LocalStore.copyAssetTree(context, "config/portal.json", file) } catch (_: Exception) { }
        }
        reload()
    }

    @Synchronized
    fun reload() {
        val text = LocalStore.readText(file)
        root = if (text != null) {
            try { LocalStore.json.parseToJsonElement(text) as? JsonObject ?: JsonObject(emptyMap()) }
            catch (_: Exception) { defaultRoot() }
        } else defaultRoot()
    }

    private fun defaultRoot(): JsonObject =
        try {
            context.assets.open("config/portal.json").bufferedReader().use { r ->
                LocalStore.json.parseToJsonElement(r.readText()) as? JsonObject ?: JsonObject(emptyMap())
            }
        } catch (_: Exception) { JsonObject(emptyMap()) }

    fun raw(): JsonObject = root

    fun brand(): Brand {
        val p = root.obj("brand") ?: return Brand()
        return Brand(
            name = p.str("name") ?: "SYNTHNET",
            tagline = p.str("tagline"),
            logoUrl = p.str("logoUrl")
        )
    }

    fun payment(): Payment {
        val p = root.obj("payment") ?: return Payment()
        return Payment(
            method = p.str("method") ?: "M-Pesa Till",
            till = p.str("till") ?: "",
            accountName = p.str("accountName") ?: "",
            managedCourtney = p.str("managedCourtney") == "true",
            supportPhone = p.str("supportPhone"),
            instructions = (p["instructions"] as? JsonArray)?.mapNotNull { (it as? kotlinx.serialization.json.JsonPrimitive)?.content } ?: emptyList()
        )
    }

    fun tiers(): List<Tier> {
        val arr = root["tiers"] as? JsonArray ?: return emptyList()
        val out = mutableListOf<Tier>()
        for (e in arr) {
            val o = e as? JsonObject ?: continue
            val id = o.str("id") ?: continue
            out.add(Tier(
                id = id,
                name = o.str("name") ?: id,
                priceKsh = o.str("priceKsh")?.toIntOrNull() ?: 0,
                minutes = o.str("minutes")?.toIntOrNull() ?: 60,
                note = o.str("note"),
                badge = o.str("badge"),
                dataCapGB = o.str("dataCapGB")?.toIntOrNull()
            ))
        }
        return out
    }

    @Synchronized
    fun saveRoot(next: JsonObject): JsonObject {
        root = next
        LocalStore.writeText(file, LocalStore.json.encodeToString(JsonObject.serializer(), next))
        return next
    }

    /** Mirrors savePortal() in src/config.js: shallow merge brand/payment/reconnect/theme, replace the rest. */
    @Synchronized
    fun patchPortal(patch: JsonObject): JsonObject {
        val cur = root
        val next = LinkedHashMap<String, JsonElement>(cur)
        patch.obj("brand")?.let { b ->
            val merged = LinkedHashMap<String, JsonElement>(cur.obj("brand") ?: JsonObject(emptyMap()))
            b.forEach { (k, v) -> merged[k] = v }
            next["brand"] = JsonObject(merged)
        }
        patch.obj("payment")?.let { p ->
            val merged = LinkedHashMap<String, JsonElement>(cur.obj("payment") ?: JsonObject(emptyMap()))
            p.forEach { (k, v) -> merged[k] = v }
            next["payment"] = JsonObject(merged)
        }
        patch["tiers"]?.let { next["tiers"] = it }
        patch["greeting"]?.let { next["greeting"] = it }
        patch["finance"]?.let { next["finance"] = it }
        patch["sound"]?.let { next["sound"] = it }
        patch.obj("reconnect")?.let { r ->
            val merged = LinkedHashMap<String, JsonElement>(cur.obj("reconnect") ?: JsonObject(emptyMap()))
            r.forEach { (k, v) -> merged[k] = v }
            next["reconnect"] = JsonObject(merged)
        }
        patch.obj("theme")?.let { t ->
            val curTheme = cur.obj("theme") ?: JsonObject(emptyMap())
            val merged = LinkedHashMap<String, JsonElement>(curTheme)
            t.forEach { (k, v) ->
                if (k == "weekday" && v is JsonObject) {
                    val wd = LinkedHashMap<String, JsonElement>(curTheme.obj("weekday") ?: JsonObject(emptyMap()))
                    v.forEach { (dk, dv) -> wd[dk] = dv }
                    merged["weekday"] = JsonObject(wd)
                } else merged[k] = v
            }
            next["theme"] = JsonObject(merged)
        }
        return saveRoot(JsonObject(next))
    }

    fun themeElement(): JsonObject = root.obj("theme") ?: JsonObject(emptyMap())
}
