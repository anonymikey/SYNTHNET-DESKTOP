package com.synthnetgo.data

import android.content.Context
import com.synthnetgo.util.LocalStore
import com.synthnetgo.util.Phone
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
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Customer messaging: decides what to send and to whom. Port of src/notify.js. */
class NotifyService(
    context: Context,
    private val portal: PortalRepository,
    private val vouchers: VoucherRepository,
    private val sms: SmsService
) {
    private val settingsFile: File = LocalStore.file(context, "sms-settings.json")
    private val stateFile: File = LocalStore.file(context, "sms-state.json")
    private val lock = Any()
    private val scheduler = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "synthnetgo-notify").apply { isDaemon = true } }
    @Volatile
    private var started = false
    private var state: JsonObject = JsonObject(emptyMap())

    /** Set by the app after PayService exists (avoids a construction cycle). */
    var paidSuccesses: () -> List<PayRecord> = { emptyList() }

    companion object {
        const val MAX_TEXT = 480
        const val TZ = "Africa/Nairobi"
        val KINDS = listOf("purchase", "voucher", "award", "reminder", "expired", "outageStart", "outageEnd")
        val PLACEHOLDERS = listOf("brand", "support", "package", "code", "expires", "amount", "receipt", "left", "credit")
        val LABELS: Map<String, String> = linkedMapOf(
            "purchase" to "Payment receipt (after a successful M-Pesa purchase)",
            "voucher" to "Voucher code (when you SMS a code from Generate vouchers)",
            "award" to "Free time awarded (Award free time, by phone number)",
            "reminder" to "Expiry reminder",
            "expired" to "Package ended",
            "outageStart" to "Outage started",
            "outageEnd" to "Service restored (with credited time)"
        )
        val SAMPLE: Map<String, String> = mapOf(
            "brand" to "SYNTHNET Demo", "support" to "0700000000", "package" to "24 Hours Unlimited",
            "code" to "SYN-ABCD-2345", "expires" to "today 6:45 PM", "amount" to "30",
            "receipt" to "UJJ12ABC34", "left" to "15 min", "credit" to "1h 20m"
        )
    }

    private fun kindDefault(kind: String): JsonObject = when (kind) {
        "purchase" -> buildJsonObject { put("enabled", true); put("template", "{brand}: KES {amount} received ({receipt}). {package} active until {expires}. Code: {code}. Help: {support}") }
        "voucher" -> buildJsonObject { put("enabled", true); put("template", "{brand}: your {package} voucher code is {code}. Join the Wi-Fi and enter it to get online. Help: {support}") }
        "award" -> buildJsonObject { put("enabled", true); put("template", "{brand}: you have been given {package} free! Code: {code}, valid until {expires}. Join the Wi-Fi and enter it. Help: {support}") }
        "reminder" -> buildJsonObject {
            put("enabled", true); put("template", "{brand}: your {package} ends in {left} ({expires}). Renew from the Wi-Fi login page to stay online. Help: {support}")
            put("leadMinutes", JsonArray(listOf(JsonPrimitive(1440), JsonPrimitive(15)))); put("minPriceKsh", 20)
        }
        "expired" -> buildJsonObject { put("enabled", false); put("template", "{brand}: your {package} has ended. Join the Wi-Fi and pick a package to get back online. Help: {support}") }
        "outageStart" -> buildJsonObject { put("enabled", true); put("template", "{brand}: we have a service interruption. Your package time is paused and will be added back once we are restored. Sorry!") }
        "outageEnd" -> buildJsonObject { put("enabled", true); put("template", "{brand}: service is back. {credit} was added to your package, now valid until {expires}. Thanks for waiting.") }
        else -> JsonObject(emptyMap())
    }

    private fun defaults(): JsonObject = buildJsonObject {
        put("enabled", true)
        put("doNotMessage", buildJsonArray { })
        for (k in KINDS) put(k, kindDefault(k))
    }

    private fun readSettingsFile(): JsonObject {
        val text = LocalStore.readText(settingsFile) ?: return JsonObject(emptyMap())
        return try { LocalStore.json.parseToJsonElement(text) as? JsonObject ?: JsonObject(emptyMap()) } catch (_: Exception) { JsonObject(emptyMap()) }
    }

    fun settings(): JsonObject {
        val saved = readSettingsFile()
        val out = LinkedHashMap<String, JsonElement>()
        out["enabled"] = JsonPrimitive(saved.bool("enabled") != false)
        val dnm = (saved["doNotMessage"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content } ?: emptyList()
        out["doNotMessage"] = JsonArray(dnm.map { JsonPrimitive(it) })
        for (k in KINDS) {
            val def = kindDefault(k)
            val merged = LinkedHashMap<String, JsonElement>(def)
            saved.obj(k)?.forEach { (key, v) -> merged[key] = v }
            out[k] = JsonObject(merged)
        }
        return JsonObject(out)
    }

    private fun cleanTemplate(t: String?, label: String): String {
        val text = (t ?: "").replace(Regex("[\\u0000-\\u0009\\u000b-\\u001f\\u007f]"), "").trim()
        if (text.isEmpty()) throw IllegalArgumentException("$label: the message cannot be empty.")
        if (text.length > MAX_TEXT) throw IllegalArgumentException("$label: too long (max $MAX_TEXT characters).")
        val bad = Regex("\\{(\\w*)\\}").findAll(text).map { it.groupValues[1] }.filter { !PLACEHOLDERS.contains(it) }.toList()
        if (bad.isNotEmpty()) throw IllegalArgumentException("$label: unknown placeholder {${bad[0]}}. Allowed: " + PLACEHOLDERS.joinToString(" ") { "{$it}" })
        return text
    }

    fun parseNumbers(input: String): Pair<List<String>, List<String>> {
        val raw = input.split(Regex("[,;\\r\\n]+")).map { it.trim() }.filter { it.isNotEmpty() }
        val good = mutableListOf<String>()
        val bad = mutableListOf<String>()
        for (token in raw) {
            val n = Phone.norm(token)
            if (n != null) { good.add(n); continue }
            val parts = token.split(Regex("\\s+")).map { Phone.norm(it) }
            if (parts.size > 1 && parts.all { it != null }) good.addAll(parts.filterNotNull()) else bad.add(token)
        }
        return Pair(good.distinct(), bad)
    }

    fun saveSettings(patch: JsonObject): JsonObject {
        synchronized(lock) {
            val cur = settings()
            val next = LinkedHashMap<String, JsonElement>(cur)
            patch.bool("enabled")?.let { next["enabled"] = JsonPrimitive(it) }
            for (k in KINDS) {
                val p = patch.obj(k) ?: continue
                val merged = LinkedHashMap<String, JsonElement>(cur.obj(k) ?: JsonObject(emptyMap()))
                p.bool("enabled")?.let { merged["enabled"] = JsonPrimitive(it) }
                p.str("template")?.let { merged["template"] = JsonPrimitive(cleanTemplate(it, LABELS[k] ?: k)) }
                if (k == "reminder") {
                    p["leadMinutes"]?.let { lm ->
                        val nums = when (lm) {
                            is JsonArray -> lm.mapNotNull { it.toString().trim('"').toIntOrNull() }
                            is JsonPrimitive -> lm.content.split(Regex("[\\s,;]+")).filter { it.isNotBlank() }.mapNotNull { it.toIntOrNull() }
                            else -> emptyList()
                        }.distinct()
                        if (nums.any { it < 1 || it > 10080 }) throw IllegalArgumentException("Reminder times must be whole minutes between 1 and 10080.")
                        if (nums.size > 4) throw IllegalArgumentException("Use at most 4 reminder times.")
                        merged["leadMinutes"] = JsonArray(nums.sortedDescending().map { JsonPrimitive(it) })
                    }
                    p["minPriceKsh"]?.let { mp ->
                        val n = (mp as? JsonPrimitive)?.content?.toDoubleOrNull()?.toInt()
                            ?: throw IllegalArgumentException("Minimum package price must be a whole number of KSh (0 or more).")
                        if (n < 0 || n > 100000) throw IllegalArgumentException("Minimum package price must be a whole number of KSh (0 or more).")
                        merged["minPriceKsh"] = JsonPrimitive(n)
                    }
                }
                next[k] = JsonObject(merged)
            }
            patch["doNotMessage"]?.let { dnm ->
                val text = when (dnm) {
                    is JsonArray -> dnm.joinToString("\n") { (it as? JsonPrimitive)?.content ?: "" }
                    is JsonPrimitive -> dnm.content
                    else -> ""
                }
                val (numbers, invalid) = parseNumbers(text)
                if (invalid.isNotEmpty()) throw IllegalArgumentException("Not a valid Kenyan number: ${invalid[0]}")
                next["doNotMessage"] = JsonArray(numbers.map { JsonPrimitive(it) })
            }
            LocalStore.writeText(settingsFile, LocalStore.json.encodeToString(JsonObject.serializer(), JsonObject(next)))
            return settings()
        }
    }

    // ---------- formatting ----------
    private fun dayKey(ms: Long): String {
        val f = SimpleDateFormat("yyyy-MM-dd", Locale.CANADA); f.timeZone = TimeZone.getTimeZone(TZ)
        return f.format(Date(ms))
    }

    private fun clock(ms: Long): String {
        val f = SimpleDateFormat("h:mm", Locale.US); f.timeZone = TimeZone.getTimeZone(TZ)
        val ap = SimpleDateFormat("a", Locale.US); ap.timeZone = TimeZone.getTimeZone(TZ)
        return f.format(Date(ms)) + " " + ap.format(Date(ms))
    }

    fun whenText(ms: Long?): String {
        if (ms == null || ms <= 0) return "when you connect"
        val now = System.currentTimeMillis()
        val k = dayKey(ms)
        return when (k) {
            dayKey(now) -> "today ${clock(ms)}"
            dayKey(now + 86_400_000L) -> "tomorrow ${clock(ms)}"
            else -> {
                val d = SimpleDateFormat("EEE d MMM", Locale.UK); d.timeZone = TimeZone.getTimeZone(TZ)
                d.format(Date(ms)) + " " + clock(ms)
            }
        }
    }

    fun span(ms: Long): String {
        val m = maxOf(1L, Math.round(ms / 60000.0))
        val d = m / 1440; val h = (m % 1440) / 60; val mm = m % 60
        return when {
            d > 0 -> if (h > 0) "${d}d ${h}h" else "${d}d"
            h > 0 -> if (mm > 0) "${h}h ${mm}m" else "${h}h"
            else -> "$m min"
        }
    }

    fun render(template: String, vars: Map<String, String?>): String =
        Regex("\\{(\\w+)\\}").replace(template) { m -> vars[m.groupValues[1]] ?: "" }
            .replace(Regex("\\s*\\(\\s*\\)"), "")
            .replace(Regex("[ \\t]{2,}"), " ")
            .replace(Regex("\\s+([.,!])"), "$1")
            .trim()

    private fun baseVars(): Map<String, String> {
        val p = portal.brand().name.ifBlank { "WiFi" }
        val s = portal.payment().supportPhone ?: ""
        return mapOf("brand" to p, "support" to s)
    }

    private fun tierName(id: String?): String =
        portal.tiers().firstOrNull { it.id == id }?.name ?: (id ?: "package")

    private fun varsFor(
        tier: String?, code: String? = null, expiresAt: Long? = null, amount: Any? = null,
        receipt: String? = null, leftMs: Long? = null, creditMs: Long? = null
    ): Map<String, String?> {
        val v = LinkedHashMap<String, String?>(baseVars())
        v["package"] = tierName(tier)
        v["code"] = code ?: ""
        v["expires"] = whenText(expiresAt)
        v["amount"] = amount?.toString() ?: ""
        v["receipt"] = receipt ?: ""
        v["left"] = if (leftMs != null) span(leftMs) else ""
        v["credit"] = if (creditMs != null) span(creditMs) else ""
        return v
    }

    fun preview(template: String): JsonObject {
        val text = render(template, SAMPLE)
        val m = sms.measure(text)
        return buildJsonObject {
            put("text", text); put("encoding", m.encoding); put("length", m.length); put("segments", m.segments)
        }
    }

    // ---------- gating ----------
    fun can(kind: String): Boolean {
        if (!sms.configured()) return false
        val s = settings()
        if (s.bool("enabled") == false) return false
        return s.obj(kind)?.bool("enabled") != false
    }

    private fun optedOut(): Set<String> =
        (settings()["doNotMessage"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content }?.toSet() ?: emptySet()

    // ---------- event messages ----------
    fun purchase(rec: PayRecord): SmsEntry? {
        if (!can("purchase")) return null
        val info = rec.voucher?.let { vouchers.getInfo(it) }
        val expiresAt = info?.long("expiresAt") ?: (System.currentTimeMillis() + rec.minutes * 60_000L)
        val text = render(
            settings().obj("purchase")?.str("template") ?: "",
            varsFor(rec.tier, rec.voucher, expiresAt, rec.amount, rec.receipt)
        )
        return sms.enqueue("purchase", listOf(rec.phone), text, dedupeKey = "purchase:${rec.id}", validUntil = System.currentTimeMillis() + 6 * 3_600_000L)
    }

    fun award(phone: String, code: String, tier: String): SmsEntry? {
        if (!can("award")) return null
        val info = vouchers.getInfo(code)
        val text = render(settings().obj("award")?.str("template") ?: "", varsFor(tier, code, info?.long("expiresAt")))
        return sms.enqueue("award", listOf(phone), text, dedupeKey = "award:$code", validUntil = System.currentTimeMillis() + 24 * 3_600_000L)
    }

    fun voucherCode(phone: String, code: String, tier: String): SmsEntry? {
        if (!can("voucher")) return null
        val text = render(settings().obj("voucher")?.str("template") ?: "", varsFor(tier, code))
        return sms.enqueue("voucher", listOf(phone), text, dedupeKey = "voucher:$code", validUntil = System.currentTimeMillis() + 24 * 3_600_000L)
    }

    fun outageStarted(): Int {
        if (!can("outageStart")) return 0
        val phones = vouchers.notifyTargets().filter { it.bool("active") == true }.mapNotNull { it.str("phone") }.distinct()
        val text = render(settings().obj("outageStart")?.str("template") ?: "", baseVars())
        var queued = 0
        for (i in phones.indices step SmsService.CHUNK) {
            val chunk = phones.subList(i, minOf(i + SmsService.CHUNK, phones.size))
            if (sms.enqueue("outage_start", chunk, text, validUntil = System.currentTimeMillis() + 3 * 3_600_000L) != null) queued += chunk.size
        }
        return queued
    }

    fun outageEnded(id: String, codes: List<String>): Int {
        sms.cancelPending("outage_start", "Service was restored before this could be sent.")
        if (!can("outageEnd")) return 0
        val credited = vouchers.notifyTargets(codes).filter {
            it.bool("active") == true && it.str("lastOutageId") == id && (it.long("lastOutageCreditMs") ?: 0) > 0
        }
        val best = LinkedHashMap<String, JsonObject>()
        for (t in credited) {
            val phone = t.str("phone") ?: continue
            val b = best[phone]
            if (b == null || (t.long("expiresAt") ?: 0) > (b.long("expiresAt") ?: 0)) best[phone] = t
        }
        var queued = 0
        for (t in best.values) {
            val phone = t.str("phone") ?: continue
            val text = render(settings().obj("outageEnd")?.str("template") ?: "",
                varsFor(t.str("tier"), t.str("code"), t.long("expiresAt"), creditMs = t.long("lastOutageCreditMs")))
            if (sms.enqueue("outage_end", listOf(phone), text, dedupeKey = "outage_end:$id:$phone", validUntil = System.currentTimeMillis() + 12 * 3_600_000L) != null) queued++
        }
        return queued
    }

    // ---------- expiry reminders ----------
    private fun loadState() {
        if (state.obj("reminded") != null || state.obj("expired") != null) return
        val text = LocalStore.readText(stateFile)
        state = try { (text?.let { LocalStore.json.parseToJsonElement(it) } as? JsonObject) ?: JsonObject(emptyMap()) } catch (_: Exception) { JsonObject(emptyMap()) }
    }

    private fun saveState() {
        try { LocalStore.writeText(stateFile, LocalStore.json.encodeToString(JsonObject.serializer(), state)) } catch (_: Exception) { }
    }

    fun sweep(isPaused: () -> Boolean) {
        if (!sms.configured()) return
        if (isPaused()) return
        val s = settings()
        val reminder = s.obj("reminder") ?: JsonObject(emptyMap())
        val expired = s.obj("expired") ?: JsonObject(emptyMap())
        if (s.bool("enabled") == false || (reminder.bool("enabled") == false && expired.bool("enabled") == false)) return
        val now = System.currentTimeMillis()
        val targets = vouchers.notifyTargets()
        val activeByPhone = LinkedHashMap<String, Long>()
        for (t in targets) {
            if (t.bool("active") == true) {
                val phone = t.str("phone") ?: continue
                activeByPhone[phone] = maxOf(activeByPhone[phone] ?: 0L, t.long("expiresAt") ?: 0L)
            }
        }
        synchronized(lock) {
            loadState()
            val reminded = LinkedHashMap<String, JsonArray>((state.obj("reminded"))?.mapValues { it.value as? JsonArray ?: buildJsonArray { } } ?: emptyMap())
            val expiredMap = LinkedHashMap<String, Long>((state.obj("expired"))?.mapValues { (it.value as? JsonPrimitive)?.content?.toLongOrNull() ?: 0L } ?: emptyMap())
            var dirty = false
            val dnm = optedOut()
            val leadList = (reminder["leadMinutes"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content?.toIntOrNull() } ?: listOf(1440, 15)
            val minPrice = reminder.int("minPriceKsh") ?: 20
            for (t in targets) {
                val code = t.str("code") ?: continue
                val exp = t.long("expiresAt") ?: continue
                val redeemedAt = t.long("redeemedAt") ?: continue
                if (t.bool("disabled") == true) continue
                val phone = t.str("phone") ?: continue
                val price = portal.tiers().firstOrNull { it.id == t.str("tier") }?.priceKsh ?: 0
                val renewed = (activeByPhone[phone] ?: 0L) > exp
                if (reminder.bool("enabled") != false && t.bool("active") == true && price >= minPrice) {
                    val left = exp - now
                    val sent = (reminded[code] ?: buildJsonArray { }).mapNotNull { (it as? JsonPrimitive)?.content?.toIntOrNull() }.toMutableList()
                    val minutes = t.int("minutes") ?: ((exp - redeemedAt) / 60000).toInt()
                    val leads = leadList.filter { it <= minutes / 2 }
                    val crossed = leads.filter { left <= it * 60000L && !sent.contains(it) }
                    if (crossed.isNotEmpty()) {
                        sent.addAll(crossed); reminded[code] = JsonArray(sent.map { JsonPrimitive(it) }); dirty = true
                        if (!renewed && !dnm.contains(phone)) {
                            val text = render(reminder.str("template") ?: "", varsFor(t.str("tier"), code, exp, leftMs = left))
                            sms.enqueue("reminder", listOf(phone), text, dedupeKey = "reminder:$code:${crossed.minOrNull()}", validUntil = exp)
                        }
                    }
                }
                if (expired.bool("enabled") == true && t.bool("active") != true && now - exp < 10 * 60_000L && !expiredMap.containsKey(code)) {
                    expiredMap[code] = now; dirty = true
                    if (!renewed && (activeByPhone[phone] ?: 0L) <= now && !dnm.contains(phone))
                        sms.enqueue("expired", listOf(phone), render(expired.str("template") ?: "", varsFor(t.str("tier"), code, exp)),
                            dedupeKey = "expired:$code", validUntil = now + 3_600_000L)
                }
            }
            val known = targets.mapNotNull { it.str("code") }.toSet()
            reminded.keys.retainAll(known)
            expiredMap.keys.retainAll(known)
            if (dirty) {
                state = buildJsonObject {
                    put("reminded", JsonObject(reminded.mapValues { (_, v) -> v as JsonElement }))
                    put("expired", JsonObject(expiredMap.mapValues { JsonPrimitive(it.value) }))
                }
                saveState()
            }
        }
    }

    fun start(isPaused: () -> Boolean) {
        if (started) return
        started = true
        sms.startWorker()
        scheduler.scheduleWithFixedDelay({ try { sweep(isPaused) } catch (_: Exception) { } }, 5, 30, TimeUnit.SECONDS)
    }

    // ---------- broadcasts ----------
    fun customers(): List<JsonObject> {
        val map = LinkedHashMap<String, LinkedHashMap<String, Any>>()
        fun touch(phone: String): LinkedHashMap<String, Any> =
            map.getOrPut(phone) { linkedMapOf("phone" to phone, "lastActivity" to 0L, "purchases" to 0, "spentKsh" to 0.0, "active" to false, "activeUntil" to 0L) }
        for (r in paidSuccesses()) {
            val phone = Phone.norm(r.phone) ?: continue
            val c = touch(phone)
            c["purchases"] = (c["purchases"] as Int) + 1
            c["spentKsh"] = (c["spentKsh"] as Double) + r.amount
            c["lastActivity"] = maxOf(c["lastActivity"] as Long, r.paidAt ?: r.createdAt)
        }
        for (t in vouchers.notifyTargets()) {
            val phone = Phone.norm(t.str("phone")) ?: continue
            val c = touch(phone)
            c["lastActivity"] = maxOf(c["lastActivity"] as Long, t.long("redeemedAt") ?: t.long("createdAt") ?: 0L)
            if (t.bool("active") == true) {
                c["active"] = true
                c["activeUntil"] = maxOf(c["activeUntil"] as Long, t.long("expiresAt") ?: 0L)
            }
        }
        return map.values.map { rec ->
            buildJsonObject {
                put("phone", rec["phone"] as String)
                put("lastActivity", rec["lastActivity"] as Long)
                put("purchases", rec["purchases"] as Int)
                put("spentKsh", rec["spentKsh"] as Double)
                put("active", rec["active"] as Boolean)
                put("activeUntil", rec["activeUntil"] as Long)
            }
        }
    }

    fun audience(kind: String = "all", numbers: String = "", days: Int = 0): JsonObject {
        val dnm = optedOut()
        var list: List<String>; var invalid: List<String> = emptyList()
        if (kind == "custom") {
            val (nums, bad) = parseNumbers(numbers)
            list = nums; invalid = bad
        } else {
            val since = if (days > 0) System.currentTimeMillis() - days * 86_400_000L else 0L
            list = customers().filter { c ->
                val active = c.bool("active") == true
                val okKind = when (kind) { "active" -> active; "lapsed" -> !active; else -> true }
                okKind && (c.long("lastActivity") ?: 0L) >= since
            }.mapNotNull { it.str("phone") }
        }
        val phones = list.filter { !dnm.contains(it) }
        return buildJsonObject {
            put("phones", JsonArray(phones.map { JsonPrimitive(it) }))
            put("excluded", list.size - phones.size)
            put("invalid", JsonArray(invalid.map { JsonPrimitive(it) }))
        }
    }

    private fun validateSchedule(input: String?): String? {
        if (input.isNullOrBlank()) return null
        val m = Regex("^(\\d{4})-(\\d{2})-(\\d{2})[T ](\\d{2}):(\\d{2})").find(input) ?: throw IllegalArgumentException("Schedule time must look like 2026-10-25 07:30.")
        val g = m.groupValues
        val f = SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US); f.timeZone = TimeZone.getTimeZone(TZ)
        val ms = f.parse("${g[1]}-${g[2]}-${g[3]} ${g[4]}:${g[5]}")?.time ?: throw IllegalArgumentException("Schedule time must look like 2026-10-25 07:30.")
        if (ms < System.currentTimeMillis() - 60_000) throw IllegalArgumentException("That schedule time is in the past.")
        return "${g[1]}-${g[2]}-${g[3]} ${g[4]}:${g[5]}"
    }

    fun broadcast(body: JsonObject): JsonObject {
        if (!sms.configured()) throw IllegalArgumentException("SMS is not set up yet. Save your Olympus API token and sender ID first.")
        val text = render(body.str("message") ?: "", baseVars())
        if (text.isBlank()) throw IllegalArgumentException("Write a message first.")
        if (text.length > MAX_TEXT) throw IllegalArgumentException("Message is too long (max $MAX_TEXT characters).")
        val schedule = validateSchedule(body.str("scheduleTime"))
        val kind = body.str("audience") ?: "all"
        val numbers = when (val n = body["numbers"]) {
            is JsonArray -> n.joinToString("\n") { (it as? JsonPrimitive)?.content ?: "" }
            is JsonPrimitive -> n.content
            else -> ""
        }
        val aud = audience(kind, numbers, body.int("days") ?: 0)
        val invalid = (aud["invalid"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content } ?: emptyList()
        if (invalid.isNotEmpty()) throw IllegalArgumentException("Not a valid Kenyan number: ${invalid[0]}")
        val phones = (aud["phones"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content } ?: emptyList()
        if (phones.isEmpty()) throw IllegalArgumentException("No recipients match that audience.")
        if (phones.size > 2000) throw IllegalArgumentException("Too many recipients for one broadcast (max 2000). Narrow the audience.")
        val batch = UUID.randomUUID().toString()
        for (i in phones.indices step SmsService.CHUNK) {
            val chunk = phones.subList(i, minOf(i + SmsService.CHUNK, phones.size))
            sms.enqueue("broadcast", chunk, text, scheduleTime = schedule, batch = batch,
                validUntil = if (schedule == null) System.currentTimeMillis() + 48 * 3_600_000L else null)
        }
        val m = sms.measure(text)
        return buildJsonObject {
            put("queued", phones.size)
            put("excluded", aud.int("excluded") ?: 0)
            put("segments", m.segments)
            put("units", m.segments * phones.size)
            if (schedule == null) put("scheduled", kotlinx.serialization.json.JsonNull) else put("scheduled", schedule)
        }
    }

    fun overview(): JsonObject = buildJsonObject {
        put("configured", sms.configured())
        put("senderConfigured", sms.senderId().isNotBlank())
        put("senderId", sms.senderId())
        put("settings", settings())
        put("labels", JsonObject(LABELS.mapValues { JsonPrimitive(it.value) }))
        put("kinds", JsonArray(KINDS.map { JsonPrimitive(it) }))
        put("placeholders", JsonArray(PLACEHOLDERS.map { JsonPrimitive(it) }))
        put("stats", sms.stats())
    }
}
