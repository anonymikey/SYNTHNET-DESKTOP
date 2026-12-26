package com.synthnetgo.data

import com.synthnetgo.util.LocalStore
import com.synthnetgo.util.arr
import com.synthnetgo.util.bool
import com.synthnetgo.util.int
import com.synthnetgo.util.obj
import com.synthnetgo.util.str
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Time-of-day portal greeting settings stored in portal.json under "greeting". Port of src/greeting.js. */
class GreetingService(private val portal: PortalRepository) {
    companion object {
        val ACCENTS: JsonArray = buildJsonArray {
            fun a(id: String, name: String) = add(buildJsonObject { put("id", id); put("name", name) })
            a("sunrise", "Sunrise (amber + rose)"); a("sky", "Sky (blue + indigo)"); a("sunset", "Sunset (orange + crimson)")
            a("night", "Night (indigo + stars)"); a("emerald", "Emerald (green + teal)"); a("violet", "Violet (purple + pink)")
        }
        val ACCENT_IDS = setOf("sunrise", "sky", "sunset", "night", "emerald", "violet")
        val PLACEHOLDERS = listOf("brand", "support", "day")
        val DEFAULTS: JsonObject = buildJsonObject {
            put("enabled", true)
            put("showClock", true)
            put("periods", buildJsonArray {
                fun p(id: String, start: Int, emoji: String, accent: String, title: String, subtitle: String) =
                    add(buildJsonObject {
                        put("id", id); put("start", start); put("emoji", emoji); put("accent", accent); put("title", title); put("subtitle", subtitle)
                    })
                p("morning", 5, "\u2600\uFE0F", "sunrise", "Good morning", "Habari za asubuhi! Welcome to {brand}. Pick a package and get online in seconds.")
                p("afternoon", 12, "\uD83C\uDF24\uFE0F", "sky", "Good afternoon", "Habari za mchana! Fast, reliable Wi-Fi from {brand}. Choose a package to connect.")
                p("evening", 17, "\uD83C\uDF06", "sunset", "Good evening", "Habari za jioni! Unwind online with {brand}. Pick a package to get started.")
                p("night", 21, "\uD83C\uDF19", "night", "Good night", "Usiku mwema! Night owl? Stay connected with {brand}.")
            })
        }
    }

    fun get(): JsonObject {
        val saved = portal.raw().obj("greeting") ?: JsonObject(emptyMap())
        val byId = LinkedHashMap<String, JsonObject>()
        (saved["periods"] as? JsonArray)?.forEach { (it as? JsonObject)?.str("id")?.let { id -> byId[id] = it as JsonObject } }
        val periods = (DEFAULTS["periods"] as JsonArray).mapNotNull { item ->
            val d = item as? JsonObject ?: return@mapNotNull null
            val merged = LinkedHashMap<String, JsonElement>(d)
            byId[d.str("id")]?.forEach { (k, v) -> merged[k] = v }
            JsonObject(merged)
        }
        return buildJsonObject {
            put("enabled", saved.bool("enabled") != false)
            put("showClock", saved.bool("showClock") != false)
            put("periods", JsonArray(periods))
        }
    }

    private fun checkText(text: String?, label: String, max: Int, required: Boolean): String {
        val t = (text ?: "").replace(Regex("[\\u0000-\\u001f\\u007f]"), " ").replace(Regex("\\s{2,}"), " ").trim()
        if (required && t.isEmpty()) throw IllegalArgumentException("$label cannot be empty.")
        if (t.length > max) throw IllegalArgumentException("$label is too long (max $max characters).")
        val bad = Regex("\\{(\\w*)\\}").findAll(t).map { it.groupValues[1] }.filter { !PLACEHOLDERS.contains(it) }.toList()
        if (bad.isNotEmpty()) throw IllegalArgumentException("$label: unknown placeholder {${bad[0]}}. Allowed: " + PLACEHOLDERS.joinToString(" ") { "{$it}" })
        return t
    }

    fun save(input: JsonObject): JsonObject {
        val cur = get()
        val nextEnabled = input.bool("enabled") ?: (cur.bool("enabled") != false)
        val nextClock = input.bool("showClock") ?: (cur.bool("showClock") != false)
        val periods = (cur["periods"] as JsonArray).map { (it as JsonObject) }.toMutableList()
        input["periods"]?.let { pEl ->
            val arr = pEl as? JsonArray ?: throw IllegalArgumentException("periods must be a list.")
            for (item in arr) {
                val p = item as? JsonObject ?: continue
                val id = p.str("id") ?: throw IllegalArgumentException("Unknown greeting period \"null\".")
                val idx = periods.indexOfFirst { it.str("id") == id }
                if (idx < 0) throw IllegalArgumentException("Unknown greeting period \"$id\".")
                val label = id.replaceFirstChar { it.uppercase() }
                val target = LinkedHashMap<String, JsonElement>(periods[idx])
                p.int("start")?.let { n ->
                    if (n < 0 || n > 23) throw IllegalArgumentException("$label: start hour must be a whole number from 0 to 23.")
                    target["start"] = JsonPrimitive(n)
                }
                p.str("accent")?.let { a ->
                    if (!ACCENT_IDS.contains(a)) throw IllegalArgumentException("$label: unknown colour style \"$a\".")
                    target["accent"] = JsonPrimitive(a)
                }
                p.str("emoji")?.let { e ->
                    val trimmed = e.trim()
                    if (trimmed.codePointCount(0, trimmed.length) > 6) throw IllegalArgumentException("$label: use at most one or two emoji.")
                    target["emoji"] = JsonPrimitive(trimmed)
                }
                p.str("title")?.let { target["title"] = JsonPrimitive(checkText(it, "$label greeting", 40, true)) }
                p.str("subtitle")?.let { target["subtitle"] = JsonPrimitive(checkText(it, "$label message", 160, false)) }
                periods[idx] = JsonObject(target)
            }
        }
        val starts = periods.map { it.int("start") ?: -1 }
        if (starts.toSet().size != starts.size) throw IllegalArgumentException("Each time of day needs a different start hour.")
        val next = buildJsonObject {
            put("enabled", nextEnabled)
            put("showClock", nextClock)
            put("periods", JsonArray(periods))
        }
        portal.patchPortal(buildJsonObject { put("greeting", next) })
        return get()
    }

    fun reset(): JsonObject {
        portal.patchPortal(buildJsonObject { put("greeting", DEFAULTS) })
        return get()
    }

    fun publicConfig(): JsonObject {
        val g = get()
        val out = LinkedHashMap<String, JsonElement>()
        g.forEach { (k, v) -> out[k] = v }
        out["serverNow"] = JsonPrimitive(System.currentTimeMillis())
        return JsonObject(out)
    }

    fun adminOverview(): JsonObject = buildJsonObject {
        put("greeting", get())
        put("defaults", DEFAULTS)
        put("accents", ACCENTS)
        put("placeholders", JsonArray(PLACEHOLDERS.map { JsonPrimitive(it) }))
        put("serverNow", System.currentTimeMillis())
    }
}
