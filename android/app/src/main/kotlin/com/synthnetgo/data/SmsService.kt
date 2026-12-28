package com.synthnetgo.data

import android.content.Context
import com.synthnetgo.util.Http
import com.synthnetgo.util.LocalStore
import com.synthnetgo.util.Phone
import com.synthnetgo.util.SettingsStore
import com.synthnetgo.util.str
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Olympus SMS (OTS) client with a persistent outbox. Port of src/sms.js. */
class SmsService(
    context: Context,
    private val settings: SettingsStore,
    private val events: EventsService
) {
    data class SendResult(val ok: Boolean, val retryable: Boolean = false, val error: String? = null, val providerRef: String = "")

    private val file: File = LocalStore.file(context, "sms-log.json")
    private val lock = Any()
    private val log = mutableListOf<SmsEntry>()
    private val running = AtomicBoolean(false)
    private val scheduler = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "synthnetgo-sms").apply { isDaemon = true } }
    @Volatile
    private var workerStarted = false

    companion object {
        const val LOG_CAP = 1000
        const val CHUNK = 50
        const val MAX_ATTEMPTS = 10
        val BACKOFF_MS = longArrayOf(20_000L, 60_000L, 180_000L, 600_000L, 1_800_000L, 3_600_000L)
        private const val GSM_CHARS = "@\u00a3\$\u00a5\u00e8\u00e9\u00f9\u00ec\u00f2\u00c7\n\u00d8\u00f8\r\u00c5\u00e5\u0394_\u03a6\u0393\u039b\u03a9\u03a0\u03a8\u03a3\u0398\u039e\u00c6\u00e6\u00df\u00c9 !\"#\u00a4%&'()*+,-./0123456789:;<=>?\u00a1ABCDEFGHIJKLMNOPQRSTUVWXYZ\u00c4\u00d6\u00d1\u00dc\u00a7\u00bf abcdefghijklmnopqrstuvwxyz\u00e4\u00f6\u00f1\u00fc\u00e0"
        private const val GSM_EXT = "^{}\\[~]|\u20ac"
    }

    init { load() }

    private fun load() {
        synchronized(lock) {
            log.clear()
            val text = LocalStore.readText(file) ?: return
            try {
                log.addAll(LocalStore.json.decodeFromString(ListSerializer(SmsEntry.serializer()), text))
            } catch (_: Exception) { }
        }
    }

    fun reload() = load()

    private fun save() {
        if (log.size > LOG_CAP) {
            val kept = log.takeLast(LOG_CAP)
            log.clear(); log.addAll(kept)
        }
        try {
            LocalStore.writeText(file, LocalStore.json.encodeToString(ListSerializer(SmsEntry.serializer()), log.toList()))
        } catch (_: Exception) { }
    }

    private fun safeProviderMessage(value: String?): String =
        (value ?: "").replace(Regex("(?i)(api[-_ ]?(?:key|secret)|authorization|bearer|token)\\s*[:=]?\\s*[^\\s,;]+"), "$1=[redacted]").take(200)

    fun configured(): Boolean = settings.otsToken.isNotBlank() && settings.otsSender.isNotBlank()
    fun senderId(): String = settings.otsSender
    fun base(): String = settings.otsBase.trimEnd('/')
    fun token(): String = settings.otsToken.trim()

    // ---------- message length ----------
    data class Measure(val encoding: String, val length: Int, val segments: Int)

    fun measure(text: String): Measure {
        val chars = text.codePoints().toArray().map { String(Character.toChars(it)) }
        var gsm = true
        var units = 0
        for (ch in chars) {
            if (ch.length == 1 && GSM_CHARS.contains(ch[0])) units += 1
            else if (ch.length == 1 && GSM_EXT.contains(ch[0])) units += 2
            else { gsm = false; break }
        }
        if (gsm) return Measure("GSM-7", units, if (units == 0) 0 else if (units <= 160) 1 else (units + 152) / 153)
        var len = 0
        for (ch in chars) len += if (ch.length > 1) 2 else 1
        return Measure("Unicode", len, if (len == 0) 0 else if (len <= 70) 1 else (len + 66) / 67)
    }

    // ---------- provider ----------
    private fun call(method: String, path: String, body: JsonObject?): Http.Result =
        Http.request(method, base() + path,
            headers = mapOf("Authorization" to "Bearer ${token()}", "Accept" to "application/json", "Content-Type" to "application/json"),
            body = body?.toString())

    private fun alertFailure(kind: String, count: Int, res: SendResult) {
        val err = res.error ?: ""
        val balance = Regex("balance|insufficient|credit|fund", RegexOption.IGNORE_CASE).containsMatchIn(err)
        val auth = Regex("token|unauthori[sz]ed|unauthenticated|sender", RegexOption.IGNORE_CASE).containsMatchIn(err)
        val title = when {
            balance -> "SMS balance is too low: customer messages are not sending"
            auth -> "Olympus SMS rejected your token or sender ID"
            res.retryable -> "SMS provider unreachable"
            else -> "An SMS could not be sent"
        }
        val message = (if (res.retryable && !balance && !auth) "Messages are waiting and will send automatically when the connection is back. ($err)"
        else "$kind message to $count recipient(s): $err" + (if (balance) " Top up on the Olympus dashboard, then press Retry in the Message log." else ""))
        events.emit("sms", if (balance || auth) "critical" else "warning", title, message, dedupeKey = "smsfail:$title", dedupeMs = 15 * 60_000L)
    }

    fun rawSend(recipients: List<String>, text: String, scheduleTime: String? = null): SendResult {
        if (!configured()) return SendResult(false, false, "SMS is not set up (token or sender ID missing).")
        val body = buildJsonObject {
            put("recipient", recipients.joinToString(","))
            put("sender_id", senderId())
            put("type", "plain")
            put("message", text)
            if (!scheduleTime.isNullOrBlank()) put("schedule_time", scheduleTime)
        }
        val res = call("POST", "/sms/send", body)
        if (!res.reachable) return SendResult(false, true, "Could not reach Olympus SMS (${res.error}).")
        val json = res.body ?: JsonObject(emptyMap())
        if (res.http in 200..399 && json.str("status") == "success") {
            val d = (json["data"] as? JsonArray)?.firstOrNull() as? JsonObject
            val ref = d?.str("uid") ?: d?.str("id") ?: ""
            return SendResult(true, providerRef = ref)
        }
        val message = safeProviderMessage(json.str("message") ?: json.str("error") ?: "HTTP ${res.http}")
        return SendResult(false, res.http == 408 || res.http == 429 || res.http >= 500, message)
    }

    fun sendHashed(recipient: String, format: String = "hashed", text: String): JsonObject {
        if (!configured()) return buildJsonObject { put("ok", false); put("error", "SMS is not set up.") }
        val body = buildJsonObject {
            put("recipient", recipient); put("recipient_format", format); put("sender_id", senderId()); put("message", text)
        }
        val res = call("POST", "/sms/send-hashed", body)
        val ok = res.http == 202 && res.body?.str("status") == "success"
        val err = if (!res.reachable) "Could not reach Olympus SMS (${res.error})."
            else res.body?.str("message") ?: if (ok) null else "HTTP ${res.http}"
        return buildJsonObject {
            put("ok", ok)
            put("error", err)
        }
    }

    fun testConnection(): JsonObject {
        if (token().isBlank()) return buildJsonObject { put("ok", false); put("error", "No API token saved yet.") }
        val res = call("GET", "/sms", null)
        if (!res.reachable) return buildJsonObject { put("ok", false); put("error", "Could not reach Olympus SMS (${res.error}).") }
        if (res.http == 401 || res.http == 403) return buildJsonObject { put("ok", false); put("error", "Olympus rejected the token. Regenerate it on the Developers page and save it again.") }
        if (res.http >= 400 || res.body?.str("status") == "error") return buildJsonObject { put("ok", false); put("error", res.body?.str("message") ?: "HTTP ${res.http}") }
        return buildJsonObject { put("ok", true) }
    }

    // ---------- outbox ----------
    fun enqueue(
        kind: String, to: List<String>, text: String, dedupeKey: String? = null,
        validUntil: Long? = null, scheduleTime: String? = null, batch: String? = null
    ): SmsEntry? {
        val entry: SmsEntry
        synchronized(lock) {
            if (dedupeKey != null && log.any { it.dedupeKey == dedupeKey && it.status != "failed" && it.status != "cancelled" }) return null
            val phones = to.mapNotNull { Phone.norm(it) }.distinct()
            if (phones.isEmpty() || text.isBlank()) return null
            val m = measure(text)
            val now = System.currentTimeMillis()
            entry = SmsEntry(
                id = UUID.randomUUID().toString(), kind = kind, to = phones, text = text,
                segments = m.segments, encoding = m.encoding, status = "queued", attempts = 0,
                createdAt = now, nextAttemptAt = now, dedupeKey = dedupeKey, validUntil = validUntil,
                scheduleTime = scheduleTime, batch = batch
            )
            log.add(entry)
            save()
        }
        scheduler.execute { tick() }
        return entry
    }

    fun tick() {
        if (!running.compareAndSet(false, true)) return
        try {
            val now = System.currentTimeMillis()
            val due = synchronized(lock) { log.filter { it.status == "queued" && it.nextAttemptAt <= now }.take(20) }
            for (e in due) {
                val cur = synchronized(lock) { log.firstOrNull { it.id == e.id } } ?: continue
                if (cur.status != "queued") continue
                if (cur.validUntil != null && System.currentTimeMillis() > cur.validUntil) {
                    update(cur.id) { it.copy(status = "cancelled", error = "No longer relevant by the time it could be sent.") }
                    continue
                }
                update(cur.id) { it.copy(attempts = it.attempts + 1) }
                val r = rawSend(cur.to, cur.text, cur.scheduleTime)
                val latest = synchronized(lock) { log.firstOrNull { it.id == e.id } } ?: continue
                if (latest.status != "queued") continue
                if (r.ok) {
                    update(cur.id) { it.copy(status = "sent", sentAt = System.currentTimeMillis(), providerRef = r.providerRef, error = null) }
                } else {
                    val attempts = latest.attempts
                    val transient = r.retryable && attempts < MAX_ATTEMPTS
                    val status = if (transient) "queued" else "failed"
                    val nextAttempt = if (transient) System.currentTimeMillis() + BACKOFF_MS[minOf(attempts - 1, BACKOFF_MS.size - 1)] else latest.nextAttemptAt
                    update(cur.id) { it.copy(status = status, error = r.error, nextAttemptAt = nextAttempt) }
                    if (status == "failed" || attempts == 1) alertFailure(cur.kind, cur.to.size, r)
                }
            }
        } catch (e: Exception) {
            System.err.println("[sms] tick failed: ${e.message}")
        } finally {
            running.set(false)
        }
    }

    private fun update(id: String, change: (SmsEntry) -> SmsEntry) {
        synchronized(lock) {
            val idx = log.indexOfFirst { it.id == id }
            if (idx >= 0) { log[idx] = change(log[idx]); save() }
        }
    }

    fun startWorker() {
        if (workerStarted) return
        workerStarted = true
        scheduler.scheduleWithFixedDelay({ try { tick() } catch (_: Exception) { } }, 1, 10, TimeUnit.SECONDS)
    }

    fun sendNow(kind: String, to: List<String>, text: String, logText: String? = null): SendResult {
        val phones = to.mapNotNull { Phone.norm(it) }.distinct()
        if (phones.isEmpty()) return SendResult(false, false, "No valid number.")
        val r = rawSend(phones, text)
        val m = measure(text)
        val now = System.currentTimeMillis()
        synchronized(lock) {
            log.add(SmsEntry(
                id = UUID.randomUUID().toString(), kind = kind, to = phones, text = logText ?: text,
                segments = m.segments, encoding = m.encoding, status = if (r.ok) "sent" else "failed", attempts = 1,
                createdAt = now, nextAttemptAt = now, sentAt = if (r.ok) now else null, error = if (r.ok) null else r.error,
                noRetry = true
            ))
            save()
        }
        if (!r.ok) alertFailure(kind, phones.size, r)
        return r
    }

    fun retry(id: String): Boolean {
        synchronized(lock) {
            val e = log.firstOrNull { it.id == id } ?: return false
            if (e.noRetry || !(e.status == "failed" || e.status == "cancelled")) return false
            val idx = log.indexOf(e)
            log[idx] = e.copy(status = "queued", attempts = 0, nextAttemptAt = 0, validUntil = null, error = null)
            save()
        }
        scheduler.execute { tick() }
        return true
    }

    fun cancel(id: String): Boolean {
        synchronized(lock) {
            val e = log.firstOrNull { it.id == id } ?: return false
            if (e.status != "queued") return false
            val idx = log.indexOf(e)
            log[idx] = e.copy(status = "cancelled", error = "Cancelled by admin.")
            save()
            return true
        }
    }

    fun cancelPending(kind: String, reason: String): Int {
        synchronized(lock) {
            var n = 0
            for (i in log.indices) {
                val e = log[i]
                if (e.kind == kind && e.status == "queued") {
                    log[i] = e.copy(status = "cancelled", error = reason.ifBlank { "Cancelled." }); n++
                }
            }
            if (n > 0) save()
            return n
        }
    }

    fun list(limit: Int = 100, status: String? = null): JsonArray {
        val snapshot = synchronized(lock) {
            log.filter { status.isNullOrBlank() || it.status == status }.takeLast(limit.coerceIn(1, 500)).reversed()
        }
        return buildJsonArray {
            for (e in snapshot) add(buildJsonObject {
                put("id", e.id); put("kind", e.kind); put("status", e.status); put("createdAt", e.createdAt)
                put("sentAt", e.sentAt); put("attempts", e.attempts); put("error", e.error ?: ""); put("retryable", !e.noRetry)
                put("recipients", e.to.size)
                put("to", if (e.to.size == 1) Phone.mask(e.to[0]) else "${e.to.size} recipients")
                put("text", e.text); put("segments", e.segments); put("scheduleTime", e.scheduleTime)
            })
        }
    }

    fun stats(): JsonObject {
        synchronized(lock) {
            val day = System.currentTimeMillis() - 86_400_000L
            val queued = log.count { it.status == "queued" }
            val sent24h = log.filter { it.status == "sent" && (it.sentAt ?: 0) > day }.sumOf { it.to.size * (it.segments.takeIf { s -> s > 0 } ?: 1) }
            val failed24h = log.count { it.status == "failed" && it.createdAt > day }
            return buildJsonObject { put("queued", queued); put("sent24h", sent24h); put("failed24h", failed24h) }
        }
    }

    fun sentUnits(): List<Pair<Long, Int>> = synchronized(lock) {
        log.filter { it.status == "sent" && it.sentAt != null }.map { (it.sentAt ?: 0L) to (it.to.size * (it.segments.takeIf { s -> s > 0 } ?: 1)) }
    }
}
