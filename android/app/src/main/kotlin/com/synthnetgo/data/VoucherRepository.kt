package com.synthnetgo.data

import android.content.Context
import com.synthnetgo.util.LocalStore
import com.synthnetgo.util.Phone
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.security.SecureRandom

/** Voucher provider ported from src/vouchers.js (local JSON provider). */
class VoucherRepository(private val context: Context) {
    private val file = LocalStore.file(context, "vouchers.json")
    private val db = LinkedHashMap<String, Voucher>()
    private val random = SecureRandom()

    companion object {
        const val MAX_DEVICES = 2
        private const val ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    }

    init { reload() }

    @Synchronized
    fun reload() {
        db.clear()
        val text = LocalStore.readText(file) ?: return
        try {
            val map = LocalStore.json.decodeFromString(
                MapSerializer(String.serializer(), Voucher.serializer()), text
            )
            db.putAll(map)
        } catch (_: Exception) {
            // v0.0.3 stored a plain list of simple vouchers: migrate it.
            try {
                val old = LocalStore.json.decodeFromString(ListSerializer(Voucher.serializer()), text)
                for (v in old) {
                    val code = (v.code ?: "").trim().uppercase()
                    if (code.isNotEmpty()) db[code] = v.copy(code = null, tier = v.tier ?: "1h")
                }
                save()
            } catch (_: Exception) { }
        }
    }

    @Synchronized
    private fun save() {
        LocalStore.writeText(
            file,
            LocalStore.json.encodeToString(MapSerializer(String.serializer(), Voucher.serializer()), db)
        )
    }

    private fun norm(c: String?): String = (c ?: "").trim().uppercase()

    private fun genCode(): String {
        fun part(): String = (1..4).map { ALPHABET[random.nextInt(ALPHABET.length)] }.joinToString("")
        return "SYN-${part()}-${part()}"
    }

    private fun devicesOf(v: Voucher): List<VoucherDevice> =
        if (v.devices.isNotEmpty()) v.devices
        else if (v.device != null) listOf(VoucherDevice(key = v.device, type = "primary", boundAt = v.redeemedAt ?: v.createdAt))
        else emptyList()

    private fun summary(code: String, v: Voucher): JsonObject = buildJsonObject {
        put("code", code)
        put("tier", v.tier)
        put("minutes", v.minutes)
        put("startedAt", v.redeemedAt)
        put("expiresAt", v.expiresAt)
        put("pausedMs", v.pausedMs)
        put("lastOutageCreditMs", v.lastOutageCreditMs)
        put("lastOutageAt", v.lastOutageAt)
    }

    fun summaryOf(code: String, v: Voucher): JsonObject = summary(norm(code), v)

    @Synchronized
    fun create(tier: String, minutes: Int, count: Int, phone: String? = null, awarded: Boolean = false, note: String? = null): List<String> {
        val made = mutableListOf<String>()
        for (i in 0 until count) {
            var c = genCode()
            while (db.containsKey(c)) c = genCode()
            db[c] = Voucher(
                tier = tier, minutes = minutes, createdAt = System.currentTimeMillis(),
                phone = phone?.takeIf { it.isNotBlank() },
                awarded = awarded,
                note = note?.take(200)
            )
            made.add(c)
        }
        save()
        return made
    }

    @Synchronized
    fun addWithCode(rawCode: String, minutes: Int): JsonObject {
        val code = norm(rawCode).ifEmpty { genCode() }
        db[code] = Voucher(tier = "custom", minutes = minutes, createdAt = System.currentTimeMillis())
        save()
        return getInfo(code) ?: buildJsonObject { put("ok", true) }
    }

    @Synchronized
    fun redeem(rawCode: String?, deviceKey: String, deviceType: String = "other"): RedeemResult {
        val code = norm(rawCode)
        val v = db[code] ?: return RedeemResult(false, "Invalid voucher code.")
        if (v.disabled) return RedeemResult(false, "This voucher has been disabled.")
        val now = System.currentTimeMillis()
        val devices = devicesOf(v).toMutableList()

        val already = devices.find { it.key == deviceKey }
        if (already != null) {
            val exp = v.expiresAt
            if (exp != null && exp <= now) return RedeemResult(false, "Voucher has expired.")
            db[code] = v; save()
            return RedeemResult(true, voucher = db[code], code = code)
        }

        // A placeholder phone slot claimed by the real phone when it first connects.
        val placeholder = devices.find { it.key == "phone:${v.phone}" && it.type == "mobile" }
        if (placeholder != null && deviceType == "mobile" && devices.none { it.type == "mobile" && it !== placeholder }) {
            val idx = devices.indexOf(placeholder)
            devices[idx] = placeholder.copy(key = deviceKey, boundAt = now)
            val next = v.copy(devices = devices, device = devices[0].key)
            db[code] = next; save()
            return RedeemResult(true, voucher = next, code = code)
        }

        if (devices.isEmpty()) {
            val started = v.copy(
                devices = listOf(VoucherDevice(key = deviceKey, type = deviceType, boundAt = now)),
                device = deviceKey, redeemedAt = now, expiresAt = now + v.minutes * 60_000L
            )
            db[code] = started; save()
            return RedeemResult(true, voucher = started, code = code)
        }

        val exp = v.expiresAt
        if (exp != null && exp <= now) return RedeemResult(false, "Voucher has expired.")
        if (deviceType == "mobile") return RedeemResult(false, "This package is already connected on a phone. Each package covers one phone, plus one companion device like a TV or laptop.")
        if (devices.size >= MAX_DEVICES) return RedeemResult(false, "Device limit reached for this package (max $MAX_DEVICES).")

        devices.add(VoucherDevice(key = deviceKey, type = deviceType, boundAt = now))
        val next = v.copy(devices = devices, device = devices[0].key)
        db[code] = next; save()
        return RedeemResult(true, voucher = next, code = code)
    }

    @Synchronized
    fun findByPhone(phone: String): JsonObject? {
        val now = System.currentTimeMillis()
        val hits = db.entries.filter { it.value.phone == phone && it.value.redeemedAt != null }
        if (hits.isEmpty()) return null
        fun status(v: Voucher): String = if (v.disabled) "disabled" else if ((v.expiresAt ?: 0) > now) "active" else "expired"
        val priority = mapOf("active" to 0, "expired" to 1, "disabled" to 2)
        val best = hits.sortedWith(compareBy({ priority[status(it.value)] ?: 3 }, { -(it.value.expiresAt ?: 0) })).first()
        val out = LinkedHashMap<String, kotlinx.serialization.json.JsonElement>()
        summary(best.key, best.value).forEach { (k, v) -> out[k] = v }
        out["status"] = kotlinx.serialization.json.JsonPrimitive(status(best.value))
        return JsonObject(out)
    }

    @Synchronized
    fun rebind(code: String?, newDeviceKey: String, deviceType: String = "mobile"): Pair<Boolean, String?> {
        val n = norm(code)
        val v = db[n] ?: return Pair(false, null)
        val now = System.currentTimeMillis()
        if (v.disabled || (v.expiresAt ?: 0) <= now || deviceType != "other") return Pair(false, null)
        val devices = devicesOf(v).toMutableList()
        if (devices.any { it.key == newDeviceKey }) return Pair(true, null)
        val companionIndex = devices.indexOfFirst { it.type == "other" && !it.viaMac }
        val previous = if (companionIndex >= 0) devices[companionIndex] else null
        if (companionIndex >= 0) devices.removeAt(companionIndex)
        if (devices.size >= MAX_DEVICES) return Pair(false, null)
        devices.add(VoucherDevice(key = newDeviceKey, type = deviceType, boundAt = now))
        db[n] = v.copy(devices = devices, device = devices[0].key)
        save()
        return Pair(true, if (previous != null && previous.key != newDeviceKey) previous.key else null)
    }

    @Synchronized
    fun rebindMobile(code: String?, newDeviceKey: String): Pair<Boolean, String?> {
        val n = norm(code)
        val v = db[n] ?: return Pair(false, null)
        val now = System.currentTimeMillis()
        if (v.disabled || (v.expiresAt ?: 0) <= now) return Pair(false, null)
        val devices = devicesOf(v).toMutableList()
        if (devices.any { it.key == newDeviceKey }) return Pair(true, null)
        val phoneSlot = devices.indexOfFirst { it.type == "mobile" || (it.type == "primary" && devices.indexOf(it) == 0) }
        var replaced: String? = null
        val next = VoucherDevice(key = newDeviceKey, type = "mobile", boundAt = now)
        if (phoneSlot >= 0) {
            replaced = devices[phoneSlot].key
            devices[phoneSlot] = next
        } else {
            if (devices.size >= MAX_DEVICES) return Pair(false, null)
            devices.add(0, next)
        }
        db[n] = v.copy(devices = devices, device = devices[0].key)
        save()
        return Pair(true, if (replaced != null && replaced != newDeviceKey) replaced else null)
    }

    @Synchronized
    fun findActiveByDevice(deviceKey: String): Pair<String, Voucher>? {
        val now = System.currentTimeMillis()
        for ((code, v) in db) {
            if (!v.disabled && (v.expiresAt ?: 0) > now && devicesOf(v).any { it.key == deviceKey }) return Pair(code, v)
        }
        return null
    }

    @Synchronized
    fun getInfo(rawCode: String?): JsonObject? {
        val code = norm(rawCode)
        val v = db[code] ?: return null
        return summary(code, v)
    }

    @Synchronized
    fun rawVoucher(rawCode: String?): Voucher? = db[norm(rawCode)]

    @Synchronized
    fun getDevices(rawCode: String?): List<JsonObject>? {
        val code = norm(rawCode)
        val v = db[code] ?: return null
        val now = System.currentTimeMillis()
        if (v.disabled || (v.expiresAt ?: 0) <= now) return null
        return devicesOf(v).mapIndexed { index, d ->
            buildJsonObject {
                put("key", d.key)
                put("type", d.type)
                put("isPrimary", index == 0)
                put("viaMac", d.viaMac)
                put("label", d.label)
                put("addedAt", d.boundAt ?: v.redeemedAt)
            }
        }
    }

    @Synchronized
    fun addTvByMac(rawCode: String?, mac: String, label: String): JsonObject {
        val n = norm(rawCode)
        val v = db[n] ?: return buildJsonObject { put("ok", false); put("error", "This package is not active.") }
        val now = System.currentTimeMillis()
        if (v.disabled || (v.expiresAt ?: 0) <= now) return buildJsonObject { put("ok", false); put("error", "This package is not active.") }
        val devices = devicesOf(v).toMutableList()
        val here = devices.find { it.key == mac }
        if (here != null) {
            if (here.type == "mobile" || here.type == "primary") return buildJsonObject { put("ok", false); put("error", "That is the address of the phone on this package. Enter your TV's address instead.") }
            val updated = here.copy(viaMac = true, label = label.ifBlank { here.label })
            devices[devices.indexOf(here)] = updated
            db[n] = v.copy(devices = devices); save()
            return buildJsonObject { put("ok", true); put("already", true) }
        }
        for ((c, o) in db) {
            if (c != n && !o.disabled && (o.expiresAt ?: 0) > now && devicesOf(o).any { it.key == mac })
                return buildJsonObject { put("ok", false); put("taken", true); put("error", "This device is already registered to another active package.") }
        }
        if (devices.size >= MAX_DEVICES) return buildJsonObject { put("ok", false); put("error", "This package already has ${devices.size} of $MAX_DEVICES devices. Remove one first, or ask for a higher device limit.") }
        devices.add(VoucherDevice(key = mac, type = "other", viaMac = true, boundAt = now, label = label.ifBlank { null }))
        db[n] = v.copy(devices = devices, device = devices[0].key); save()
        return buildJsonObject { put("ok", true) }
    }

    @Synchronized
    fun carryOverTvs(rawCode: String?): Int {
        val n = norm(rawCode)
        val v = db[n] ?: return 0
        val phone = v.phone ?: return 0
        val exp = v.expiresAt ?: return 0
        if (exp <= 0) return 0
        val now = System.currentTimeMillis()
        val devices = devicesOf(v).toMutableList()
        var added = 0
        val earlier = db.entries.filter { it.key != n && it.value.phone == phone }
            .sortedByDescending { it.value.redeemedAt ?: 0 }
        for ((_, o) in earlier) {
            for (d in devicesOf(o)) {
                if (!d.viaMac || devices.size >= MAX_DEVICES || devices.any { it.key == d.key }) continue
                val activeElsewhere = db.any { (c, p) ->
                    c != n && !p.disabled && (p.expiresAt ?: 0) > now && devicesOf(p).any { it.key == d.key }
                }
                if (activeElsewhere) continue
                devices.add(VoucherDevice(key = d.key, type = "other", viaMac = true, boundAt = now, label = d.label))
                added++
            }
        }
        if (added > 0) { db[n] = v.copy(devices = devices, device = devices[0].key); save() }
        return added
    }

    @Synchronized
    fun removeCompanion(rawCode: String?, deviceKey: String): Boolean {
        val n = norm(rawCode)
        val v = db[n] ?: return false
        val now = System.currentTimeMillis()
        if (v.disabled || (v.expiresAt ?: 0) <= now) return false
        val devices = devicesOf(v).toMutableList()
        val idx = devices.indexOfFirst { it.key == deviceKey && it.type == "other" && devices.indexOf(it) > 0 }
        if (idx < 0) return false
        devices.removeAt(idx)
        db[n] = v.copy(devices = devices, device = devices.firstOrNull()?.key); save()
        return true
    }

    @Synchronized
    fun snapshotActive(at: Long = System.currentTimeMillis()): List<JsonObject> =
        db.entries.filter { !it.value.disabled && it.value.redeemedAt != null && (it.value.expiresAt ?: 0) > at }
            .map { (code, v) ->
                buildJsonObject {
                    put("code", code)
                    put("startedAt", maxOf(at, v.redeemedAt ?: at))
                    put("expiresAt", v.expiresAt)
                }
            }

    @Synchronized
    fun extendForOutage(id: String, snapshots: List<JsonObject>, endedAt: Long): Int {
        var changed = 0
        for (s in snapshots) {
            val code = norm(s["code"]?.let { (it as? kotlinx.serialization.json.JsonPrimitive)?.content })
            val v = db[code] ?: continue
            if (v.disabled || v.lastOutageId == id) continue
            val startedAt = s["startedAt"]?.let { (it as? kotlinx.serialization.json.JsonPrimitive)?.content?.toLongOrNull() } ?: endedAt
            val creditMs = maxOf(0L, endedAt - maxOf(startedAt, v.redeemedAt ?: startedAt))
            db[code] = v.copy(
                expiresAt = (v.expiresAt ?: endedAt) + creditMs,
                pausedMs = v.pausedMs + creditMs,
                lastOutageCreditMs = creditMs,
                lastOutageAt = endedAt,
                lastOutageId = id
            )
            changed++
        }
        if (changed > 0) save()
        return changed
    }

    @Synchronized
    fun notifyTargets(codes: List<String>? = null): List<JsonObject> {
        val now = System.currentTimeMillis()
        val want = codes?.map { norm(it) }?.toSet()
        return db.entries.filter { it.value.phone != null && (want == null || want.contains(it.key)) }
            .map { (code, v) ->
                buildJsonObject {
                    put("code", code)
                    put("phone", v.phone)
                    put("tier", v.tier)
                    put("minutes", v.minutes)
                    put("createdAt", v.createdAt)
                    put("redeemedAt", v.redeemedAt)
                    put("expiresAt", v.expiresAt)
                    put("awarded", v.awarded)
                    put("disabled", v.disabled)
                    put("active", !v.disabled && v.redeemedAt != null && (v.expiresAt ?: 0) > now)
                    put("lastOutageCreditMs", v.lastOutageCreditMs)
                    put("lastOutageId", v.lastOutageId)
                }
            }
    }

    @Synchronized
    fun salesCandidates(): List<JsonObject> =
        db.entries.filter { it.value.redeemedAt != null && !it.value.awarded && !it.value.disabled }
            .map { (code, v) ->
                buildJsonObject {
                    put("code", code)
                    put("tier", v.tier)
                    put("redeemedAt", v.redeemedAt)
                    put("phone", v.phone)
                }
            }

    @Synchronized
    fun snapshot(): List<JsonObject> =
        db.entries.filter { it.value.redeemedAt != null && it.value.expiresAt != null }
            .map { (code, v) ->
                buildJsonObject {
                    put("code", code)
                    put("tier", v.tier)
                    put("phone", v.phone)
                    put("expiresAt", v.expiresAt)
                    put("disabled", v.disabled)
                }
            }

    @Synchronized
    fun list(limit: Int = 100): List<JsonObject> {
        val now = System.currentTimeMillis()
        return db.entries.map { (code, v) ->
            buildJsonObject {
                put("code", code)
                put("tier", v.tier)
                put("minutes", v.minutes)
                put("createdAt", v.createdAt)
                put("expiresAt", v.expiresAt)
                put("devices", kotlinx.serialization.json.JsonArray(devicesOf(v).map { kotlinx.serialization.json.JsonPrimitive(it.type) }))
                put("awarded", v.awarded)
                put("note", v.note)
                put("phone", v.phone?.let { Phone.mask(it) })
                val status = if (v.disabled) "disabled" else if (v.redeemedAt == null) "unused" else if ((v.expiresAt ?: 0) > now) "active" else "expired"
                put("status", status)
            }
        }.sortedByDescending { it["createdAt"]?.let { (it as? kotlinx.serialization.json.JsonPrimitive)?.content?.toLongOrNull() } ?: 0L }.take(limit)
    }

    @Synchronized
    fun disable(rawCode: String?): Boolean {
        val n = norm(rawCode)
        val v = db[n] ?: return false
        db[n] = v.copy(disabled = true); save()
        return true
    }

    @Synchronized
    fun remove(rawCode: String?): Boolean {
        val n = norm(rawCode)
        val r = db.remove(n) != null
        if (r) save()
        return r
    }

    fun count(): Int = synchronized(this) { db.size }
}
