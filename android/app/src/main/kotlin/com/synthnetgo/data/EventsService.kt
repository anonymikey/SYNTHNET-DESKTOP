package com.synthnetgo.data

import android.content.Context
import com.synthnetgo.util.LocalStore
import com.synthnetgo.util.arr
import com.synthnetgo.util.bool
import com.synthnetgo.util.int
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
import java.util.concurrent.atomic.AtomicLong

/** Activity log and admin notification bell. Port of src/events.js. */
class EventsService(context: Context) {
    private val file = LocalStore.file(context, "notifications.json")
    private val lock = Any()
    private val seq = AtomicLong(0)
    private val idSeq = AtomicLong(0)
    private var seenId = 0L
    private val items = mutableListOf<JsonObject>()
    private val muted = mutableSetOf<String>()
    private var meta = JsonObject(emptyMap())

    /** Called with an unread item when new activity is recorded. The listener must not block. */
    @Volatile
    var onActivity: ((JsonObject) -> Unit)? = null

    /** Called when read state or the stored list changes. The listener must not block. */
    @Volatile
    var onChanged: (() -> Unit)? = null

    companion object {
        const val MAX_ITEMS = 1500
        const val MAX_AGE_MS = 90L * 86400e3.toLong()
        val LEVELS = listOf("info", "success", "warning", "critical")
        val CATEGORY_IDS = listOf("payments", "customers", "outage", "sms", "security", "admin", "system", "updates")
        val CATEGORIES: JsonArray = buildJsonArray {
            fun cat(id: String, label: String, icon: String) = add(buildJsonObject { put("id", id); put("label", label); put("icon", icon) })
            cat("payments", "Payments", "\uD83D\uDCB0")
            cat("customers", "Customers", "\uD83D\uDC64")
            cat("outage", "Outages", "\uD83D\uDCE1")
            cat("sms", "SMS", "\u2709\uFE0F")
            cat("security", "Security", "\uD83D\uDEE1\uFE0F")
            cat("admin", "Admin changes", "\u2699\uFE0F")
            cat("system", "System", "\uD83D\uDDA5\uFE0F")
            cat("updates", "Updates", "\u2B06\uFE0F")
        }
    }

    init { load() }

    private fun load() {
        synchronized(lock) {
            items.clear(); muted.clear()
            val text = LocalStore.readText(file) ?: return
            try {
                val root = LocalStore.json.parseToJsonElement(text) as? JsonObject ?: return
                seq.set(root.long("seq") ?: 0)
                idSeq.set(root.long("idSeq") ?: seq.get())
                seenId = root.long("seenId") ?: 0
                (root["items"] as? JsonArray)?.forEach { (it as? JsonObject)?.let { o -> items.add(o) } }
                (root.obj("prefs")?.arr("muted"))?.forEach { (it as? JsonPrimitive)?.content?.let { m -> if (CATEGORY_IDS.contains(m)) muted.add(m) } }
                meta = root.obj("meta") ?: JsonObject(emptyMap())
            } catch (_: Exception) { }
        }
    }

    private fun save() {
        val root = buildJsonObject {
            put("seq", seq.get())
            put("idSeq", idSeq.get())
            put("seenId", seenId)
            put("items", JsonArray(items.toList()))
            put("prefs", buildJsonObject { put("muted", JsonArray(muted.map { JsonPrimitive(it) })) })
            put("meta", meta)
        }
        try { LocalStore.writeText(file, LocalStore.json.encodeToString(JsonObject.serializer(), root)) } catch (_: Exception) { }
    }

    fun reload() {
        load()
        fireChanged()
    }

    private fun fireActivity(item: JsonObject) {
        if (item.bool("read") == true) return
        try { onActivity?.invoke(item) } catch (_: Exception) { }
    }

    private fun fireChanged() {
        try { onChanged?.invoke() } catch (_: Exception) { }
    }

    private fun clip(s: String?, n: Int): String = (s ?: "").replace(Regex("[\\u0000-\\u001f\\u007f]"), " ").trim().take(n)

    fun emit(
        category: String, level: String, title: String, message: String = "",
        silent: Boolean = false, dedupeKey: String? = null, dedupeMs: Long = 600_000L,
        dedupeMode: String = "merge", ringAt: Int = 0, meta: JsonObject? = null,
        force: Boolean = false, notify: Boolean = true
    ): JsonObject? {
        synchronized(lock) {
            val cat = if (CATEGORY_IDS.contains(category)) category else "system"
            val lvl = if (LEVELS.contains(level)) level else "info"
            if (!force && muted.contains(cat)) return null
            val now = System.currentTimeMillis()
            if (dedupeKey != null) {
                val prev = items.lastOrNull { it.str("key") == dedupeKey && now - (it.long("ts") ?: 0) < dedupeMs }
                if (prev != null) {
                    if (dedupeMode == "skip") return prev
                    val merged = LinkedHashMap<String, JsonElement>(prev)
                    merged["count"] = JsonPrimitive((prev.int("count") ?: 1) + 1)
                    merged["ts"] = JsonPrimitive(now)
                    merged["rev"] = JsonPrimitive((prev.long("rev") ?: 0))
                    merged["message"] = JsonPrimitive(clip(message, 400))
                    val updated = JsonObject(merged)
                    items[items.indexOf(prev)] = updated
                    seq.incrementAndGet()
                    save()
                    if (notify) fireActivity(updated)
                    return updated
                }
            }
            val id = idSeq.incrementAndGet()
            val rev = seq.incrementAndGet()
            val item = buildJsonObject {
                put("id", id); put("rev", rev); put("ts", now); put("category", cat); put("level", lvl)
                put("title", clip(title, 120).ifEmpty { "Activity" }); put("message", clip(message, 400))
                if (meta != null) put("meta", meta)
                put("read", silent); put("count", 1)
                if (dedupeKey != null) put("key", dedupeKey)
            }
            items.add(item)
            val cutoff = now - MAX_AGE_MS
            if (items.size > MAX_ITEMS || (items.isNotEmpty() && (items[0].long("ts") ?: 0) < cutoff)) {
                val kept = items.filter { (it.long("ts") ?: 0) >= cutoff }
                items.clear(); items.addAll(kept.takeLast(MAX_ITEMS))
            }
            save()
            if (notify) fireActivity(item)
            return item
        }
    }

    private fun view(x: JsonObject): JsonObject = x

    fun list(limit: Int = 50, beforeRev: Long = 0, sinceRev: Long = 0, category: String? = null, unread: Boolean = false): JsonObject {
        synchronized(lock) {
            val lim = limit.coerceIn(1, 200)
            var list = items.sortedByDescending { it.long("rev") ?: 0 }
            if (sinceRev > 0) list = list.filter { (it.long("rev") ?: 0) > sinceRev }
            if (beforeRev > 0) list = list.filter { (it.long("rev") ?: 0) < beforeRev }
            if (!category.isNullOrBlank() && CATEGORY_IDS.contains(category)) list = list.filter { it.str("category") == category }
            if (unread) list = list.filter { it.bool("read") != true }
            return buildJsonObject {
                put("items", JsonArray(list.take(lim).map { view(it) }))
                put("hasMore", list.size > lim)
            }
        }
    }

    fun counts(): JsonObject {
        synchronized(lock) {
            val unread = items.filter { it.bool("read") != true }
            val byCategory = LinkedHashMap<String, Int>()
            for (x in unread) { val c = x.str("category") ?: "system"; byCategory[c] = (byCategory[c] ?: 0) + 1 }
            var top = "info"
            for (x in unread) {
                val l = x.str("level") ?: "info"
                if (LEVELS.indexOf(l) > LEVELS.indexOf(top)) top = l
            }
            val unseen = unread.count { (it.long("rev") ?: 0) > seenId }
            return buildJsonObject {
                put("unread", unread.size)
                put("unseen", unseen)
                put("latestRev", seq.get())
                put("seenRev", seenId)
                put("byCategory", JsonObject(byCategory.mapValues { JsonPrimitive(it.value) }))
                put("total", items.size)
                put("topLevel", top)
            }
        }
    }

    fun markRead(ids: List<Long>?, all: Boolean, category: String?): Int {
        synchronized(lock) {
            var n = 0
            val want = ids?.toSet()
            for (i in items.indices) {
                val x = items[i]
                if (x.bool("read") == true) continue
                val hit = if (all) (category.isNullOrBlank() || x.str("category") == category) else (want != null && want.contains(x.long("id")))
                if (hit) {
                    val m = LinkedHashMap<String, JsonElement>(x); m["read"] = JsonPrimitive(true)
                    items[i] = JsonObject(m); n++
                }
            }
            if (n > 0) {
                save()
                fireChanged()
            }
            return n
        }
    }

    fun markSeen(): Long {
        synchronized(lock) {
            if (seenId != seq.get()) { seenId = seq.get(); save() }
            return seenId
        }
    }

    fun clear(scope: String): Int {
        synchronized(lock) {
            val before = items.size
            if (scope == "all") { items.clear(); seenId = seq.get() }
            else { items.removeAll { it.bool("read") == true } }
            save()
            val removed = before - items.size
            if (removed > 0) fireChanged()
            return removed
        }
    }

    fun prefs(): JsonObject = buildJsonObject { put("muted", JsonArray(muted.toList().map { JsonPrimitive(it) })) }

    fun setMuted(list: List<String>) {
        synchronized(lock) {
            if (list.any { !CATEGORY_IDS.contains(it) }) throw IllegalArgumentException("Unknown notification category.")
            muted.clear(); muted.addAll(list)
            save()
        }
    }

    fun overview(): JsonObject = buildJsonObject {
        put("counts", counts())
        put("prefs", prefs())
        put("categories", CATEGORIES)
    }

    /** Emits "package expired" entries for vouchers that expired since the last check. */
    fun sweepExpired(vouchers: VoucherRepository, paused: Boolean, tierNames: Map<String, String>) {
        if (paused) return
        synchronized(lock) {
            val now = System.currentTimeMillis()
            val from = meta.long("expirySweepAt") ?: now
            for (v in vouchers.snapshot()) {
                val exp = v.long("expiresAt") ?: continue
                if (v.bool("disabled") == true || exp <= from || exp > now) continue
                val code = v.str("code") ?: continue
                val tier = v.str("tier") ?: ""
                val phone = v.str("phone")
                emit(
                    category = "customers", level = "info", silent = true, title = "Package expired",
                    message = (tierNames[tier] ?: tier) + (if (phone != null) " \u00b7 $phone" else "") + " \u00b7 $code",
                    dedupeKey = "expired:$code", dedupeMs = 86400_000L, dedupeMode = "skip"
                )
            }
            val m = LinkedHashMap<String, JsonElement>(meta); m["expirySweepAt"] = JsonPrimitive(now)
            meta = JsonObject(m); save()
        }
    }
}
