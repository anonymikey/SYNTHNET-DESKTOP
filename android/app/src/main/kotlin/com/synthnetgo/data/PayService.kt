package com.synthnetgo.data

import android.content.Context
import com.synthnetgo.util.Http
import com.synthnetgo.util.LocalStore
import com.synthnetgo.util.Phone
import com.synthnetgo.util.SettingsStore
import com.synthnetgo.util.bool
import com.synthnetgo.util.long
import com.synthnetgo.util.num
import com.synthnetgo.util.obj
import com.synthnetgo.util.str
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * M-Pesa STK Push through Courtney Tech (https://courtneytech.xyz/dev-docs).
 * Port of src/pay.js:
 *   start  POST /v2/stkpush
 *   verify POST /v2/status      (the only thing that can grant internet)
 * A webhook only triggers a server-to-server /v2/status check.
 */
class PayService(
    context: Context,
    private val settings: SettingsStore,
    private val portal: PortalRepository,
    private val vouchers: VoucherRepository,
    private val sessions: SessionManager,
    private val outage: OutageService,
    private val notify: NotifyService,
    private val events: EventsService
) {
    data class RedeemActivate(val ok: Boolean, val result: JsonObject)

    private val file: File = LocalStore.file(context, "payments.json")
    private val lock = Any()
    private val db = LinkedHashMap<String, PayRecord>()
    private val scheduler = Executors.newScheduledThreadPool(2) { r -> Thread(r, "synthnetgo-pay").apply { isDaemon = true } }
    private val watching = ConcurrentHashMap.newKeySet<String>()
    private val inflight = ConcurrentHashMap<String, Any>()
    private val random = SecureRandom()

    companion object {
        const val WATCH_EVERY = 5500L
        const val PENDING_MAX = 150_000L
        const val STATUS_MIN_GAP = 5000L
        const val OPEN_PAY_MS = 90_000L
        const val MAX_RESUME_AGE = 10 * 60_000L
    }

    init { reload() }

    fun reload() {
        synchronized(lock) {
            db.clear()
            val text = LocalStore.readText(file) ?: return
            try {
                db.putAll(LocalStore.json.decodeFromString(MapSerializer(String.serializer(), PayRecord.serializer()), text))
            } catch (_: Exception) { }
        }
    }

    private fun save() {
        LocalStore.writeText(file, LocalStore.json.encodeToString(MapSerializer(String.serializer(), PayRecord.serializer()), db))
    }

    fun enabled(): Boolean {
        val key = settings.courtneyKey.trim()
        val secret = settings.courtneySecret.trim()
        val account = settings.courtneyAccount.trim().toLongOrNull() ?: 0L
        return key.isNotBlank() && secret.isNotBlank() && !key.startsWith("your_", true) && !secret.startsWith("your_", true) && account > 0
    }

    private fun api(method: String, path: String, body: JsonObject?): Http.Result {
        val base = settings.courtneyBase.trim().trimEnd('/').ifBlank { "https://courtneytech.xyz/api" }
        return Http.request(
            method, base + path,
            mapOf("X-API-Key" to settings.courtneyKey.trim(), "X-API-Secret" to settings.courtneySecret.trim(), "Content-Type" to "application/json"),
            body?.toString(), 20000
        )
    }

    private fun safeProviderMessage(value: String?): String =
        (value ?: "").replace(Regex("(?i)(api[-_ ]?(?:key|secret)|authorization|bearer|token)\\s*[:=]?\\s*[^\\s,;]+"), "$1=[redacted]").take(200)

    private fun tierName(id: String?): String = portal.tiers().firstOrNull { it.id == id }?.name ?: (id ?: "")

    private fun newRef(): String {
        val b = ByteArray(5); random.nextBytes(b)
        return "SN" + b.joinToString("") { "%02X".format(it) }
    }

    private fun find(id: String): PayRecord? = synchronized(lock) { db[id] }

    private fun replace(rec: PayRecord) {
        synchronized(lock) { if (db.containsKey(rec.id)) { db[rec.id] = rec; save() } }
    }

    fun start(tierId: String?, rawPhone: String?, ip: String, mac: String?, deviceType: String): JsonObject {
        if (!enabled()) return buildJsonObject { put("ok", false); put("message", "Online payment is not set up yet. Please use the manual steps below.") }
        val tier = portal.tiers().firstOrNull { it.id == tierId }
            ?: return buildJsonObject { put("ok", false); put("message", "Unknown package.") }
        val msisdn = Phone.norm(rawPhone)
            ?: return buildJsonObject { put("ok", false); put("message", "Enter a valid Safaricom number, e.g. 0712345678.") }

        val open = synchronized(lock) {
            db.values.firstOrNull { it.status == "pending" && it.ip == ip && System.currentTimeMillis() - it.createdAt < OPEN_PAY_MS }
        }
        if (open != null) return buildJsonObject { put("ok", true); put("id", open.id); put("resumed", true) }

        val now = System.currentTimeMillis()
        val rec = PayRecord(
            id = UUID.randomUUID().toString(), ref = newRef(), tier = tier.id, minutes = tier.minutes,
            amount = tier.priceKsh, phone = msisdn, ip = ip, mac = mac, key = mac ?: ip,
            deviceType = if (deviceType == "other") "other" else "mobile", status = "pending",
            createdAt = now, lastQuery = now
        )
        val account = settings.courtneyAccount.trim().toLongOrNull() ?: 0L
        val body = buildJsonObject {
            put("payment_account_id", account)
            put("phone", msisdn)
            put("amount", tier.priceKsh)
            put("reference", rec.ref)
            put("description", "SYNTHNET WiFi")
        }
        val res = api("POST", "/v2/stkpush", body)
        if (!res.reachable) {
            events.emit("payments", "warning", "M-Pesa service unreachable",
                "A customer tried to pay but the payment provider could not be reached. Check the phone's internet.",
                dedupeKey = "pay-unreachable", dedupeMs = 15 * 60_000L)
            return buildJsonObject { put("ok", false); put("message", "Payment service unreachable. Try again shortly.") }
        }
        val d = res.body ?: JsonObject(emptyMap())
        val checkoutId = d.str("checkoutRequestId") ?: d.str("checkout_request_id")
        val txId = d.str("transactionId") ?: d.str("transaction_id")
        if (res.http >= 400 || d.bool("success") != true || checkoutId.isNullOrBlank()) {
            val failed = rec.copy(
                status = "failed", checkoutId = checkoutId, transactionId = txId,
                message = safeProviderMessage("HTTP ${res.http}: ${d.str("message") ?: "no checkout id"}")
            )
            synchronized(lock) { db[failed.id] = failed; save() }
            val level = if (res.http == 401 || res.http == 402) "critical" else "warning"
            val extra = if (res.http == 402) " (top up your Courtney Tech wallet)" else if (res.http == 401) " (check the API key and secret)" else ""
            events.emit("payments", level, "M-Pesa request rejected by the provider", (failed.message ?: "") + extra,
                dedupeKey = "pay-rejected", dedupeMs = 15 * 60_000L)
            val msg = if (res.http == 400) (d.str("message") ?: "Check your number and try again.")
            else "Online payment is temporarily unavailable. Please pay manually or contact support."
            return buildJsonObject { put("ok", false); put("message", msg) }
        }
        val stored = rec.copy(checkoutId = checkoutId, transactionId = txId)
        synchronized(lock) { db[stored.id] = stored; save() }
        events.emit("payments", "info", "M-Pesa request sent",
            "${Phone.mask(stored.phone)} \u00b7 ${tierName(stored.tier)} \u00b7 KSh ${stored.amount}",
            silent = true, dedupeKey = "payreq:${stored.id}", dedupeMode = "skip")
        watch(stored.id)
        return buildJsonObject {
            put("ok", true); put("id", stored.id); put("ref", stored.ref)
            put("amount", stored.amount); put("tier", stored.tier)
        }
    }

    private fun watch(id: String) {
        if (!watching.add(id)) return
        scheduler.schedule({ stepWatch(id) }, 5200, TimeUnit.MILLISECONDS)
    }

    private fun stepWatch(id: String) {
        val rec = find(id)
        if (rec == null || rec.status != "pending") { watching.remove(id); return }
        try {
            if (System.currentTimeMillis() - rec.lastQuery >= STATUS_MIN_GAP) verify(rec.id)
        } catch (e: Exception) { System.err.println("[pay] stepWatch failed for $id: ${e.message}") }
        val now = find(id)
        if (now != null && now.status == "pending" && System.currentTimeMillis() - now.createdAt > PENDING_MAX) timeoutRec(now)
        val after = find(id)
        if (after == null || after.status != "pending") { watching.remove(id); return }
        scheduler.schedule({ stepWatch(id) }, WATCH_EVERY, TimeUnit.MILLISECONDS)
    }

    fun resumePending() {
        val now = System.currentTimeMillis()
        val pending = synchronized(lock) { db.values.filter { it.status == "pending" && now - it.createdAt < MAX_RESUME_AGE }.map { it.id } }
        for (id in pending) watch(id)
    }

    private fun timeoutRec(rec: PayRecord) {
        replace(rec.copy(status = "timeout", message = "No response from M-Pesa. If money was deducted, contact support."))
        events.emit("payments", "warning", "Payment timed out",
            "${Phone.mask(rec.phone)} \u00b7 ${tierName(rec.tier)} \u00b7 KSh ${rec.amount} \u00b7 ${rec.ref}. No answer from M-Pesa; if the customer says money was deducted, check your M-Pesa statement.",
            dedupeKey = "paytimeout:${rec.id}", dedupeMode = "skip")
    }

    /** Ask Courtney Tech what really happened. Only "completed" for OUR checkout id and amount grants access. */
    fun verify(recId: String) {
        val rec = find(recId) ?: return
        if (rec.status == "success" || rec.checkoutId == null) return
        replace(rec.copy(lastQuery = System.currentTimeMillis()))
        val res = api("POST", "/v2/status", buildJsonObject { put("checkout_request_id", rec.checkoutId) })
        val d = res.body ?: return
        if (!res.reachable) {
            events.emit("payments", "warning", "M-Pesa service unreachable while checking a payment",
                "${Phone.mask(rec.phone)} \u00b7 ${tierName(rec.tier)} \u00b7 KSh ${rec.amount} \u00b7 ${res.error ?: "no response"}. The check will retry automatically.",
                dedupeKey = "pay-verify-unreachable", dedupeMs = 15 * 60_000L)
            return
        }
        if (d.bool("success") == false) return
        when ((d.str("status") ?: "").lowercase()) {
            "completed" -> {
                val paid = d.num("amountKes") ?: d.long("amountKes")?.toDouble()
                if (paid != null && paid.toInt() != rec.amount) {
                    replace(rec.copy(status = "failed", message = "Amount mismatch (paid $paid, expected ${rec.amount})"))
                    events.emit("payments", "critical", "Payment amount mismatch",
                        "${Phone.mask(rec.phone)} paid KSh $paid for a KSh ${rec.amount} package (${rec.ref}). Access was NOT granted. Check M-Pesa and refund or fix manually.",
                        dedupeKey = "mismatch:${rec.id}", dedupeMode = "skip")
                    return
                }
                settle(rec, d)
            }
            "cancelled" -> {
                replace(rec.copy(status = "cancelled", message = d.str("resultDesc") ?: "Payment cancelled."))
                events.emit("payments", "info", "Payment cancelled by customer",
                    "${Phone.mask(rec.phone)} \u00b7 ${tierName(rec.tier)} \u00b7 KSh ${rec.amount}",
                    silent = true, dedupeKey = "paycancel:${rec.id}", dedupeMode = "skip")
            }
            "failed" -> {
                val msg = d.str("resultDesc") ?: "Payment failed."
                replace(rec.copy(status = "failed", message = msg))
                events.emit("payments", "warning", "Payment failed",
                    "${Phone.mask(rec.phone)} \u00b7 ${tierName(rec.tier)} \u00b7 KSh ${rec.amount} \u00b7 $msg",
                    dedupeKey = "payfail:${rec.id}", dedupeMode = "skip")
            }
        }
    }

    private fun settle(rec: PayRecord, d: JsonObject): PayRecord {
        val current = find(rec.id) ?: return rec
        if (current.status == "success") return current
        synchronized(inflight.computeIfAbsent(rec.id) { Any() }) {
            val again = find(rec.id) ?: return rec
            if (again.status == "success") return again
            val existingVoucher = again.voucher
            val code = existingVoucher ?: vouchers.create(again.tier, again.minutes, 1, phone = again.phone).first()
            val updated = again.copy(
                voucher = code,
                receipt = d.str("mpesaReceipt") ?: d.str("receipt"),
                transactionId = again.transactionId ?: (d.str("transactionId") ?: d.str("transaction_id")),
                paidAt = System.currentTimeMillis(), status = "success", message = null
            )
            synchronized(lock) { db[updated.id] = updated; save() }
            val returning = synchronized(lock) {
                db.values.any { it.id != updated.id && it.status == "success" && it.phone == updated.phone }
            }
            val meta = buildJsonObject {
                put("amount", updated.amount)
                put("receipt", updated.receipt)
                put("tier", updated.tier)
                put("newCustomer", !returning)
            }
            events.emit("payments", "success", "Payment received: KSh ${updated.amount}",
                "${tierName(updated.tier)} \u00b7 ${Phone.mask(updated.phone)} \u00b7 ${updated.receipt ?: "no receipt"} \u00b7 ${if (returning) "returning" else "NEW"} customer",
                dedupeKey = "paid:${updated.id}", dedupeMode = "skip", meta = meta)
            activate(updated, updated.ip, updated.deviceType)
            try { notify.purchase(updated) } catch (_: Exception) { }
            return updated
        }
        return find(rec.id) ?: rec
    }

    fun activate(rec: PayRecord, ip: String = rec.ip, deviceType: String = "mobile"): RedeemActivate {
        val code = rec.voucher ?: return RedeemActivate(false, buildJsonObject { put("ok", false); put("error", "Activation failed.") })
        return try {
            val r = vouchers.redeem(code, rec.key, deviceType)
            if (!r.ok || r.voucher == null) return RedeemActivate(false, buildJsonObject { put("ok", false); put("error", r.error ?: "Activation failed.") })
            outage.trackVoucher(code)
            val expiresAt = r.voucher.expiresAt ?: (System.currentTimeMillis() + r.voucher.minutes * 60_000L)
            sessions.set(ip, Session(ip = ip, key = rec.key, code = code, expiresAt = expiresAt))
            sessions.clearRevoked(rec.key)
            vouchers.carryOverTvs(code)
            val result = buildJsonObject {
                put("ok", true)
                put("code", code)
                put("tier", r.voucher.tier)
                put("minutes", r.voucher.minutes)
                put("startedAt", r.voucher.redeemedAt)
                put("expiresAt", expiresAt)
                put("voucher", vouchers.getInfo(code) ?: JsonNull)
                put("outage", outage.status())
            }
            RedeemActivate(true, result)
        } catch (e: Exception) {
            events.emit("payments", "critical", "Customer paid but internet was not unlocked",
                "${Phone.mask(rec.phone)} \u00b7 ${rec.ref} \u00b7 ${e.message}. Use Award free time or generate a voucher for them.",
                dedupeKey = "activate-fail:${rec.id}", dedupeMode = "skip")
            RedeemActivate(false, buildJsonObject { put("ok", false); put("error", "Activation failed.") })
        }
    }

    /** Portal polling; Courtney Tech asks for >= 5 s between status checks. */
    fun poll(id: String, ip: String, mac: String?, deviceType: String): JsonObject {
        val rec = find(id) ?: return buildJsonObject { put("status", "unknown"); put("message", "Payment not found.") }
        if (rec.ip != ip && !(mac != null && rec.mac == mac)) return buildJsonObject { put("status", "unknown"); put("message", "Payment not found.") }
        if (rec.status == "pending" && System.currentTimeMillis() - rec.lastQuery >= STATUS_MIN_GAP) {
            try { verify(rec.id) } catch (_: Exception) { }
            val after = find(id)
            if (after != null && after.status == "pending" && System.currentTimeMillis() - after.createdAt > PENDING_MAX) timeoutRec(after)
        }
        val now = find(id) ?: return buildJsonObject { put("status", "unknown"); put("message", "Payment not found.") }
        if (now.status == "success") {
            val a = activate(now, ip, deviceType)
            return if (a.ok) {
                val out = LinkedHashMap<String, JsonElement>()
                out["status"] = JsonPrimitive("success")
                out["receipt"] = JsonPrimitive(now.receipt ?: "")
                a.result.forEach { (k, v) -> out[k] = v }
                JsonObject(out)
            } else buildJsonObject { put("status", "failed"); put("message", a.result.str("error") ?: "Could not activate.") }
        }
        return buildJsonObject {
            put("status", now.status)
            put("message", now.message)
            put("elapsedMs", System.currentTimeMillis() - now.createdAt)
        }
    }

    /** Webhook: never trusts the body; only re-checks OUR pending payment with /v2/status. */
    fun onCallback(payload: JsonObject): JsonObject {
        val merged = LinkedHashMap<String, JsonElement>()
        payload.obj("data")?.forEach { (k, v) -> merged[k] = v }
        payload.forEach { (k, v) -> merged[k] = v }
        val d = JsonObject(merged)
        val tid = d.str("transactionId") ?: d.str("transaction_id")
        val cid = d.str("checkoutRequestId") ?: d.str("checkout_request_id")
        val recs = synchronized(lock) { db.values.toList() }
        var rec = recs.find { (tid != null && it.transactionId == tid) || (cid != null && it.checkoutId == cid) }
        if (rec == null) {
            val phone = d.str("phone")?.let { Phone.norm(it) }
            val amount = d.num("amountKes") ?: d.long("amountKes")?.toDouble()
            if (phone != null && amount != null) {
                rec = recs.filter { (it.status == "pending" || it.status == "timeout") && it.phone == phone && it.amount == amount.toInt() }
                    .sortedByDescending { it.createdAt }.firstOrNull()
            }
        }
        if (rec == null) return buildJsonObject { put("matched", false) }
        if (System.currentTimeMillis() - rec.lastQuery >= 3000) {
            try { verify(rec.id) } catch (_: Exception) { }
        }
        val after = find(rec.id) ?: rec
        return buildJsonObject { put("matched", true); put("status", after.status) }
    }

    fun list(limit: Int = 50): List<JsonObject> {
        val recs = synchronized(lock) { db.values.sortedByDescending { it.createdAt }.take(limit) }
        return recs.map { r ->
            buildJsonObject {
                put("id", r.id); put("ref", r.ref); put("tier", r.tier); put("amount", r.amount)
                put("status", r.status); put("createdAt", r.createdAt); put("message", r.message ?: "")
                put("receipt", r.receipt ?: ""); put("phone", Phone.mask(r.phone))
            }
        }
    }

    fun successes(): List<PayRecord> = synchronized(lock) { db.values.filter { it.status == "success" } }

    fun allRecords(): List<PayRecord> = synchronized(lock) { db.values.toList() }

    fun accounts(): JsonObject {
        val res = api("GET", "/v2/accounts", null)
        if (!res.reachable) throw IllegalStateException("Could not reach Courtney Tech (${res.error}).")
        val d = res.body ?: JsonObject(emptyMap())
        if (res.http >= 400 || d.bool("success") == false) throw IllegalStateException(d.str("message") ?: "Courtney Tech answered HTTP ${res.http}")
        return buildJsonObject {
            put("accounts", JsonArray((d["accounts"] as? JsonArray ?: JsonArray(emptyList<JsonElement>())).mapNotNull { item ->
                val a = item as? JsonObject ?: return@mapNotNull null
                buildJsonObject {
                    put("id", a.str("payment_account_id") ?: a.str("id"))
                    put("type", a.str("type"))
                    put("name", a.str("displayName") ?: a.str("businessName"))
                    put("primary", a.bool("isPrimary") == true)
                }
            }))
        }
    }

    private fun webhookKey(): String {
        val mac = Mac.getInstance("HmacSHA256")
        val key = (if (settings.adminToken.isNotBlank()) settings.adminToken else "synthnet").toByteArray()
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        val hex = mac.doFinal("courtneytech-webhook".toByteArray()).joinToString("") { "%02x".format(it) }
        return hex.take(24)
    }

    fun webhookKeyOk(k: String?): Boolean {
        if (k == null) return false
        return MessageDigest.isEqual(k.toByteArray(), webhookKey().toByteArray())
    }

    fun startWatcher(isPaused: () -> Boolean, expiredSweep: () -> Unit) {
        scheduler.scheduleWithFixedDelay({
            try { resumePending(); expiredSweep() } catch (e: Exception) { System.err.println("[pay] watcher failed: ${e.message}") }
        }, 5, 30, TimeUnit.SECONDS)
    }
}
