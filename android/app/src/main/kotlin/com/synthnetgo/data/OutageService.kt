package com.synthnetgo.data

import android.content.Context
import com.synthnetgo.util.LocalStore
import com.synthnetgo.util.arr
import com.synthnetgo.util.long
import com.synthnetgo.util.obj
import com.synthnetgo.util.str
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.util.UUID

/** Outage tracking and package credit. Port of src/outage.js. */
class OutageService(
    context: Context,
    private val vouchers: VoucherRepository,
    private val sessions: SessionManager
) {
    private val file = LocalStore.file(context, "outage.json")
    private val lock = Any()
    private var active: JsonObject? = null
    private var transitionInProgress = false

    init { load() }

    private fun load() {
        val text = LocalStore.readText(file) ?: return
        try {
            val root = LocalStore.json.parseToJsonElement(text) as? JsonObject ?: return
            active = root.obj("active")
            active?.long("startedAt")?.let { sessions.pauseForOutage(it) }
        } catch (_: Exception) { }
    }

    private fun save() {
        val cur = active
        val root = buildJsonObject { if (cur == null) put("active", kotlinx.serialization.json.JsonNull) else put("active", cur) }
        LocalStore.writeText(file, LocalStore.json.encodeToString(JsonObject.serializer(), root))
    }

    fun reload() {
        synchronized(lock) { active = null; load() }
    }

    fun status(): JsonObject {
        val a = active
        return if (a != null) buildJsonObject { put("active", true); put("startedAt", a.long("startedAt")) }
        else buildJsonObject { put("active", false) }
    }

    fun isActive(): Boolean = active != null

    @Synchronized
    fun start(): JsonObject {
        if (transitionInProgress) throw IllegalStateException("An outage update is already in progress.")
        if (active != null) throw IllegalStateException("An outage is already active.")
        transitionInProgress = true
        try {
            val startedAt = System.currentTimeMillis()
            val snapshots = vouchers.snapshotActive(startedAt)
            val record = buildJsonObject {
                put("id", UUID.randomUUID().toString())
                put("startedAt", startedAt)
                put("vouchers", JsonArray(snapshots))
            }
            active = record
            save()
            sessions.pauseForOutage(startedAt)
            return status()
        } finally { transitionInProgress = false }
    }

    fun trackVoucher(code: String) {
        synchronized(lock) {
            val a = active ?: return
            val info = vouchers.getInfo(code) ?: return
            val startedAt = info.long("startedAt") ?: return
            val expiresAt = info.long("expiresAt") ?: return
            if (expiresAt <= System.currentTimeMillis()) return
            val list = (a["vouchers"] as? JsonArray)?.mapNotNull { it as? JsonObject }?.toMutableList() ?: mutableListOf()
            val snap = buildJsonObject {
                put("code", code)
                put("startedAt", maxOf(a.long("startedAt") ?: startedAt, startedAt))
                put("expiresAt", expiresAt)
            }
            val idx = list.indexOfFirst { it.str("code") == code }
            if (idx == -1) list.add(snap) else list[idx] = snap
            val next = buildJsonObject {
                put("id", a.str("id"))
                put("startedAt", a.long("startedAt"))
                put("vouchers", JsonArray(list))
            }
            active = next
            save()
        }
    }

    fun resolve(): JsonObject {
        val a: JsonObject
        synchronized(lock) {
            if (transitionInProgress) throw IllegalStateException("An outage update is already in progress.")
            if (active == null) throw IllegalStateException("There is no active outage to resolve.")
            a = active!!
            transitionInProgress = true
        }
        try {
            val endedAt = System.currentTimeMillis()
            val id = a.str("id") ?: ""
            val snapshots = (a["vouchers"] as? JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()
            val credited = vouchers.extendForOutage(id, snapshots, endedAt)
            val expiries = LinkedHashMap<String, Long>()
            for (s in snapshots) {
                val code = s.str("code") ?: continue
                val info = vouchers.getInfo(code)
                val exp = info?.long("expiresAt")
                if (exp != null) expiries[code] = exp
            }
            val startedAt = a.long("startedAt") ?: endedAt
            synchronized(lock) { active = null; save() }
            sessions.resumeAfterOutage(endedAt, expiries)
            return buildJsonObject {
                put("active", false)
                put("endedAt", endedAt)
                put("durationMs", maxOf(0L, endedAt - startedAt))
                put("packagesCredited", credited)
                put("id", id)
                put("codes", buildJsonArray { for (s in snapshots) s.str("code")?.let { add(kotlinx.serialization.json.JsonPrimitive(it)) } })
            }
        } finally {
            synchronized(lock) { transitionInProgress = false }
        }
    }
}
