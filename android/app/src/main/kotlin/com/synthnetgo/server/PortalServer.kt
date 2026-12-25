package com.synthnetgo.server

import android.content.Context
import com.synthnetgo.data.Brand
import com.synthnetgo.data.Payment
import com.synthnetgo.data.PortalPatch
import com.synthnetgo.data.PortalRepository
import com.synthnetgo.data.Session
import com.synthnetgo.data.SessionManager
import com.synthnetgo.data.Tier
import com.synthnetgo.data.VoucherRepository
import com.synthnetgo.util.LocalStore
import io.ktor.server.application.*
import io.ktor.server.cio.*
import io.ktor.server.engine.*
import io.ktor.server.plugins.contentnegotiation.*
import io.ktor.serialization.kotlinx.json.*
import io.ktor.server.routing.*
import io.ktor.server.http.content.*
import io.ktor.server.response.*
import io.ktor.server.request.*
import io.ktor.http.*
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File

class PortalServer(private val context: Context) {
    val portalRepo = PortalRepository(context)
    val voucherRepo = VoucherRepository(context)
    val sessionManager = SessionManager()

    private val webDir = File(context.filesDir, "web")
    private var server: ApplicationEngine? = null

    fun start() {
        LocalStore.copyAssetTree(context, "public", File(webDir, "public"))
        LocalStore.copyAssetTree(context, "admin-ui", File(webDir, "admin-ui"))
        SessionManager.startSweep(sessionManager)

        server = embeddedServer(CIO, port = 8080, host = "0.0.0.0") {
            install(ContentNegotiation) { json(LocalStore.json) }
            routing {
                get("/api/config") { call.respond(buildConfig()) }
                get("/api/status") {
                    val ip = call.request.header("X-Forwarded-For") ?: call.request.local.remoteHost
                    val authed = sessionManager.isAuthed(ip)
                    val s = sessionManager.get(ip)
                    call.respond(buildJsonObject {
                        put("authenticated", authed)
                        put("expiresAt", s?.expiresAt)
                        put("voucher", s?.let { voucherInfo(it.code) } ?: JsonNull)
                        put("outage", buildJsonObject { put("active", false) })
                    })
                }
                post("/api/login") {
                    val ip = call.request.header("X-Forwarded-For") ?: call.request.local.remoteHost
                    val body = try { call.receive<LoginRequest>() } catch (_: Exception) { LoginRequest() }
                    val code = body.code?.trim().orEmpty()
                    if (code.isEmpty()) {
                        call.respond(HttpStatusCode.BadRequest, mapOf("ok" to false, "error" to "Enter a voucher code."))
                        return@post
                    }
                    if (voucherRepo.findByCode(code) == null) voucherRepo.add(code, 60)
                    val v = voucherRepo.redeem(code, ip)
                    val minutes = v?.minutes ?: 60
                    val expiresAt = System.currentTimeMillis() + minutes * 60_000L
                    sessionManager.set(ip, Session(ip = ip, key = ip, code = code, expiresAt = expiresAt))
                    call.respond(buildJsonObject {
                        put("ok", true)
                        put("expiresAt", expiresAt)
                        put("code", code)
                        put("voucher", voucherInfo(code))
                        put("outage", buildJsonObject { put("active", false) })
                    })
                }
                post("/api/logout") {
                    val ip = call.request.header("X-Forwarded-For") ?: call.request.local.remoteHost
                    sessionManager.remove(ip)
                    call.respond(buildJsonObject { put("ok", true) })
                }
                get("/api/vouchers") { call.respond(voucherRepo.list()) }
                post("/api/vouchers") {
                    val body = try { call.receive<VoucherCreateRequest>() } catch (_: Exception) { VoucherCreateRequest() }
                    val code = body.code?.trim().orEmpty().ifEmpty { "V-" + System.currentTimeMillis() }
                    val minutes = body.minutes.takeIf { it > 0 } ?: 60
                    val v = voucherRepo.add(code, minutes)
                    call.respond(v)
                }
                get("/api/sessions") { call.respond(sessionManager.all()) }
                get("/api/portal") { call.respond(portalRepo.portal()) }
                post("/api/portal") {
                    val patch = try { call.receive<PortalPatch>() } catch (_: Exception) { null }
                    val updated = if (patch != null) portalRepo.patchPortal(patch) else portalRepo.portal()
                    call.respond(updated)
                }

                staticFiles("/", File(webDir, "public"), "index.html")
                staticFiles("/admin", File(webDir, "admin-ui"), "index.html")
            }
        }
        server?.start(wait = false)
    }

    fun stop() { server?.stop(1000, 2000) }

    private fun buildConfig(): ConfigResponse {
        val p = portalRepo.portal()
        val greeting = p.greeting as? JsonObject
        val sound = p.sound as? JsonObject
        fun hasG(k: String) = greeting?.containsKey(k) == true
        fun hasS(k: String) = sound?.containsKey(k) == true
        val greetingObj = buildJsonObject {
            if (greeting != null) greeting.forEach { (k, v) -> put(k, v) }
            if (!hasG("enabled")) put("enabled", true)
            if (!hasG("showClock")) put("showClock", true)
            if (!hasG("periods")) put("periods", defaultPeriods())
            put("serverNow", System.currentTimeMillis())
        }
        val soundObj = buildJsonObject {
            if (sound != null) sound.forEach { (k, v) -> put(k, v) }
            if (!hasS("enabled")) put("enabled", false)
            if (!hasS("preset")) put("preset", "chime")
            if (!hasS("volume")) put("volume", 0.5)
            if (!hasS("customUrl")) put("customUrl", JsonNull)
        }
        return ConfigResponse(
            brand = p.brand,
            payment = p.payment,
            tiers = p.tiers,
            payments = PaymentsInfo(enabled = true, managedCourtney = p.payment.managedCourtney),
            greeting = greetingObj,
            sound = soundObj,
            reconnect = ReconnectInfo(phones = emptyList()),
            sms = SmsInfo(receipts = false),
            theme = ThemeInfo(
                template = "default",
                animations = p.theme?.let { (it as? JsonObject)?.get("animations")?.toString()?.trim('"') != "false" } ?: true,
                customBackground = false
            ),
            portalUrl = "http://localhost:8080"
        )
    }

    private fun voucherInfo(code: String): JsonElement {
        val v = voucherRepo.findByCode(code)
        return buildJsonObject {
            put("code", code)
            put("minutes", v?.minutes ?: 60)
            put("expiresAt", v?.expiresAt)
        }
    }

    private fun defaultPeriods(): JsonArray = buildJsonArray {
        val periods = listOf(
            "morning" to Triple(5, "☀️", "Good morning"),
            "afternoon" to Triple(12, "🌤️", "Good afternoon"),
            "evening" to Triple(17, "🌆", "Good evening"),
            "night" to Triple(21, "🌙", "Good night")
        )
        for ((id, t) in periods) {
            add(buildJsonObject {
                put("id", id)
                put("start", t.first)
                put("emoji", t.second)
                put("accent", "sky")
                put("title", t.third)
                put("subtitle", "Welcome to {brand}.")
            })
        }
    }
}

// Supporting data classes for the API
@kotlinx.serialization.Serializable
data class ConfigResponse(
    val brand: Brand,
    val payment: Payment,
    val tiers: List<Tier>,
    val payments: PaymentsInfo,
    val greeting: JsonElement,
    val sound: JsonElement,
    val reconnect: ReconnectInfo,
    val sms: SmsInfo,
    val theme: ThemeInfo,
    val portalUrl: String
)

@kotlinx.serialization.Serializable
data class PaymentsInfo(val enabled: Boolean, val managedCourtney: Boolean)

@kotlinx.serialization.Serializable
data class ThemeInfo(val template: String, val animations: Boolean, val customBackground: Boolean)

@kotlinx.serialization.Serializable
data class ReconnectInfo(val phones: List<String>)

@kotlinx.serialization.Serializable
data class SmsInfo(val receipts: Boolean)

@kotlinx.serialization.Serializable
data class LoginRequest(val code: String? = null)

@kotlinx.serialization.Serializable
data class VoucherCreateRequest(val code: String? = null, val minutes: Int = 60)