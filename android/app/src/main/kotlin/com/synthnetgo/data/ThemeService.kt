package com.synthnetgo.data

import android.content.Context
import com.synthnetgo.util.LocalStore
import com.synthnetgo.util.arr
import com.synthnetgo.util.bool
import com.synthnetgo.util.long
import com.synthnetgo.util.obj
import com.synthnetgo.util.str
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.util.Base64
import java.util.Calendar

/** Portal theme templates and auto (holiday/weekday) resolution. Port of src/themes.js + resolveTheme in src/config.js. */
class ThemeService(private val context: Context, private val portal: PortalRepository) {
    companion object {
        val TEMPLATES: JsonArray = buildJsonArray {
            fun t(id: String, name: String, group: String) = add(buildJsonObject { put("id", id); put("name", name); put("group", group) })
            t("default", "Default (Cyan)", "Standard")
            t("independence", "Independence / Madaraka / Jamhuri Day", "Holidays")
            t("labour", "Labour Day", "Holidays")
            t("christmas", "Christmas \u2014 Evergreen & Snowfall", "Holidays")
            t("newyear", "New Year \u2014 Midnight Glow", "Holidays")
            t("valentine", "Valentine's Day", "Holidays")
            t("easter", "Easter", "Holidays")
            t("eid", "Eid", "Holidays")
            t("diwali", "Diwali", "Holidays")
            t("mon", "Monday \u2014 Blue", "Weekday")
            t("tue", "Tuesday \u2014 Teal", "Weekday")
            t("wed", "Wednesday \u2014 Violet", "Weekday")
            t("thu", "Thursday \u2014 Amber", "Weekday")
            t("fri", "Friday \u2014 Party Pink", "Weekday")
            t("sat", "Saturday \u2014 Green", "Weekday")
            t("sun", "Sunday \u2014 Calm Slate", "Weekday")
        }
        val IDS = setOf("default", "independence", "labour", "christmas", "newyear", "valentine", "easter", "eid", "diwali", "mon", "tue", "wed", "thu", "fri", "sat", "sun")
        val DEFAULT_WEEKDAY = mapOf(
            "sunday" to "sun", "monday" to "mon", "tuesday" to "tue", "wednesday" to "wed",
            "thursday" to "thu", "friday" to "fri", "saturday" to "sat"
        )
        val WEEKDAY_NAMES = listOf("sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday")
    }

    fun resolve(p: JsonObject? = null): JsonObject {
        val theme = p?.obj("theme") ?: portal.themeElement()
        val manual = theme.str("manualTemplate")?.takeIf { IDS.contains(it) } ?: "default"
        if (theme.bool("customBackground") == true) {
            return buildJsonObject {
                put("template", manual)
                put("customBackground", true)
                put("backgroundUrl", "/theme-bg?v=${theme.long("bgVersion") ?: 0}")
            }
        }
        if ((theme.str("mode") ?: "manual") != "auto") {
            return buildJsonObject { put("template", manual); put("customBackground", false) }
        }
        val cal = Calendar.getInstance()
        val mmdd = "%02d-%02d".format(cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH))
        val holiday = (theme["holidays"] as? JsonArray)?.mapNotNull { it as? JsonObject }?.firstOrNull { it.str("date") == mmdd }
        if (holiday != null) {
            return buildJsonObject {
                put("template", holiday.str("template")?.takeIf { IDS.contains(it) } ?: "default")
                put("customBackground", false)
                put("holidayName", holiday.str("name") ?: mmdd)
            }
        }
        val wd = LinkedHashMap(DEFAULT_WEEKDAY)
        theme.obj("weekday")?.forEach { (k, v) -> (v as? JsonPrimitive)?.content?.let { if (IDS.contains(it)) wd[k] = it } }
        val dayName = WEEKDAY_NAMES[cal.get(Calendar.DAY_OF_WEEK) - 1]
        return buildJsonObject {
            put("template", wd[dayName] ?: "default")
            put("customBackground", false)
        }
    }

    fun saveTheme(body: JsonObject): JsonObject {
        val patch = LinkedHashMap<String, JsonElement>()
        body.str("mode")?.let { m ->
            if (m != "manual" && m != "auto") throw IllegalArgumentException("mode must be \"manual\" or \"auto\".")
            patch["mode"] = JsonPrimitive(m)
        }
        body.str("manualTemplate")?.let { t ->
            if (!IDS.contains(t)) throw IllegalArgumentException("Unknown template \"$t\".")
            patch["manualTemplate"] = JsonPrimitive(t)
        }
        body.bool("animations")?.let { patch["animations"] = JsonPrimitive(it) }
        body.obj("weekday")?.let { wd ->
            val out = LinkedHashMap<String, JsonElement>()
            for ((day, tmplEl) in wd) {
                if (!WEEKDAY_NAMES.contains(day)) throw IllegalArgumentException("Unknown weekday \"$day\".")
                val tmpl = (tmplEl as? JsonPrimitive)?.content ?: ""
                if (!IDS.contains(tmpl)) throw IllegalArgumentException("Unknown template \"$tmpl\" for $day.")
                out[day] = JsonPrimitive(tmpl)
            }
            patch["weekday"] = JsonObject(out)
        }
        body.arr("holidays")?.let { list ->
            val out = mutableListOf<JsonElement>()
            for (item in list) {
                val h = item as? JsonObject ?: continue
                val date = h.str("date") ?: ""
                val tmpl = h.str("template") ?: ""
                if (!Regex("^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$").matches(date))
                    throw IllegalArgumentException("Bad date \"$date\" (use MM-DD).")
                if (!IDS.contains(tmpl)) throw IllegalArgumentException("Unknown template \"$tmpl\" for $date.")
                out.add(buildJsonObject {
                    put("date", date)
                    put("name", (h.str("name") ?: "").trim().take(60).ifEmpty { date })
                    put("template", tmpl)
                })
            }
            patch["holidays"] = JsonArray(out)
        }
        val saved = portal.patchPortal(buildJsonObject { put("theme", JsonObject(patch)) })
        return buildJsonObject {
            put("theme", saved.obj("theme") ?: JsonObject(emptyMap()))
            put("resolved", resolve(saved))
        }
    }

    private fun decodeImage(dataUrl: String?, maxBytes: Int): Pair<String, ByteArray>? {
        val m = Regex("^data:image/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$").matchEntire((dataUrl ?: "").trim()) ?: return null
        val ext = if (m.groupValues[1] == "jpeg") "jpg" else m.groupValues[1]
        val bytes = try { Base64.getDecoder().decode(m.groupValues[2]) } catch (_: Exception) { return null }
        if (bytes.isEmpty() || bytes.size > maxBytes) return null
        return Pair(ext, bytes)
    }

    fun saveBackground(dataUrl: String?): JsonObject {
        val img = decodeImage(dataUrl, 2 * 1024 * 1024) ?: throw IllegalArgumentException("Upload a PNG, JPG or WEBP image up to 2 MB.")
        val cur = portal.themeElement()
        val version = (cur.long("bgVersion") ?: 0) + 1
        val target = File(context.filesDir, "theme-bg.${img.first}")
        target.writeBytes(img.second)
        val saved = portal.patchPortal(buildJsonObject {
            put("theme", buildJsonObject {
                put("customBackground", true); put("customExt", ".${img.first}"); put("bgVersion", version)
            })
        })
        return buildJsonObject { put("ok", true); put("resolved", resolve(saved)) }
    }

    fun clearBackground(): JsonObject {
        val saved = portal.patchPortal(buildJsonObject { put("theme", buildJsonObject { put("customBackground", false) }) })
        return buildJsonObject { put("ok", true); put("resolved", resolve(saved)) }
    }

    fun saveLogo(dataUrl: String?): JsonObject {
        val img = decodeImage(dataUrl, 1_500_000) ?: throw IllegalArgumentException("Upload a PNG, JPG or WEBP image up to 1.5 MB.")
        val cur = portal.raw().obj("brand")
        val version = (cur?.long("logoVersion") ?: 0) + 1
        File(context.filesDir, "brand-logo.${img.first}").writeBytes(img.second)
        val saved = portal.patchPortal(buildJsonObject {
            put("brand", buildJsonObject {
                put("logoUrl", "/brand-logo?v=$version"); put("logoExt", ".${img.first}"); put("logoVersion", version)
            })
        })
        return buildJsonObject { put("ok", true); put("logoUrl", saved.obj("brand")?.str("logoUrl")) }
    }

    fun clearLogo(): JsonObject {
        val saved = portal.patchPortal(buildJsonObject { put("brand", buildJsonObject { put("logoUrl", kotlinx.serialization.json.JsonNull) }) })
        return buildJsonObject { put("ok", true); put("portal", saved) }
    }

    fun backgroundFile(): File? {
        val th = portal.themeElement()
        if (th.bool("customBackground") != true) return null
        val ext = th.str("customExt") ?: return null
        val f = File(context.filesDir, "theme-bg$ext")
        return if (f.exists()) f else null
    }

    fun logoFile(): File? {
        val b = portal.raw().obj("brand") ?: return null
        if (b.str("logoUrl").isNullOrBlank()) return null
        val ext = b.str("logoExt") ?: return null
        val f = File(context.filesDir, "brand-logo$ext")
        return if (f.exists()) f else null
    }

    fun adminOverview(): JsonObject {
        val p = portal.raw()
        val cal = Calendar.getInstance()
        return buildJsonObject {
            put("theme", p.obj("theme") ?: JsonObject(emptyMap()))
            put("resolved", resolve(p))
            put("templates", TEMPLATES)
            put("images", buildJsonArray { })
            put("imageFolder", LocalStore.file(context, "theme-library").absolutePath)
            put("today", "%04d-%02d-%02d".format(cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH)))
        }
    }
}
