package com.synthnetgo.server

import android.content.Context
import android.util.Log
import com.synthnetgo.data.BackupService
import com.synthnetgo.data.EventsService
import com.synthnetgo.data.FinanceService
import com.synthnetgo.data.GreetingService
import com.synthnetgo.data.HotspotController
import com.synthnetgo.data.IncomeService
import com.synthnetgo.data.NativeNotifications
import com.synthnetgo.data.NotifyService
import com.synthnetgo.data.OutageService
import com.synthnetgo.data.PayService
import com.synthnetgo.data.PortalRepository
import com.synthnetgo.data.Session
import com.synthnetgo.data.SessionManager
import com.synthnetgo.data.SmsService
import com.synthnetgo.data.ThemeService
import com.synthnetgo.data.VoucherRepository
import com.synthnetgo.util.LocalStore
import com.synthnetgo.util.Phone
import com.synthnetgo.util.SettingsStore
import com.synthnetgo.util.arr
import com.synthnetgo.util.bool
import com.synthnetgo.util.int
import com.synthnetgo.util.obj
import com.synthnetgo.util.str
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.application.Application
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.ApplicationCallPipeline
import io.ktor.server.application.call
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.ApplicationEngine
import io.ktor.server.engine.embeddedServer
import io.ktor.server.http.content.staticFiles
import io.ktor.server.plugins.contentnegotiation.ContentNegotiation
import io.ktor.server.request.header
import io.ktor.server.request.receiveText
import io.ktor.server.response.respond
import io.ktor.server.response.respondFile
import io.ktor.server.response.respondRedirect
import io.ktor.server.response.respondText
import io.ktor.server.routing.delete
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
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
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap

class PortalServer(private val context: Context) {
    val settings = SettingsStore(context)
    val portalRepo = PortalRepository(context)
    val voucherRepo = VoucherRepository(context)
    val sessionManager = SessionManager()
    val events = EventsService(context)
    val nativeNotifs = NativeNotifications(context, events)
    val sms = SmsService(context, settings, events)
    val notify = NotifyService(context, portalRepo, voucherRepo, sms)
    val outage = OutageService(context, voucherRepo, sessionManager)
    val pay = PayService(context, settings, portalRepo, voucherRepo, sessionManager, outage, notify, events)
    val greeting = GreetingService(portalRepo)
    val theme = ThemeService(context, portalRepo)
    val finance = FinanceService(portalRepo)
    val income = IncomeService(portalRepo, voucherRepo, pay, sms, finance)
    val backup = BackupService(context)
    val gate = GateProxy(context) { ip -> gateAllows(ip) }
    val captive = CaptivePortalRedirector(context)
    val hotspot = HotspotController(context) {
        try { captive.stop() } catch (_: Exception) { }
        try { gate.stop() } catch (_: Exception) { }
    }

    private val webDir = File(context.filesDir, "web")
    private var server: ApplicationEngine? = null
    private val throttles = ConcurrentHashMap<String, Pair<Int, Long>>()
    private val adminSessions = ConcurrentHashMap<String, Long>()
    private val reconnectPending = ConcurrentHashMap<String, ReconnectCode>()
    private val reconnectSends = ConcurrentHashMap<String, MutableList<Long>>()
    private val random = SecureRandom()

    private data class ReconnectCode(val salt: String, val hash: String, val exp: Long, var tries: Int, val sentAt: Long)

    @Volatile
    var ready: Boolean = false
        private set

    @Volatile
    var lastError: String? = null
        private set

    init {
        nativeNotifs.attach()
        notify.paidSuccesses = { pay.successes() }
    }

    @Synchronized
    fun start() {
        if (ready) return
        lastError = null
        try {
            Log.i(TAG, "Starting portal server on port $PORT")
            LocalStore.copyAssetTree(context, "public", File(webDir, "public"))
            LocalStore.copyAssetTree(context, "admin-ui", File(webDir, "admin-ui"))
            SessionManager.startSweep(sessionManager)
            notify.start { outage.isActive() }
            try { captive.cleanup() } catch (_: Exception) { }
            pay.resumePending()
            pay.startWatcher(
                isPaused = { outage.isActive() },
                expiredSweep = {
                    events.sweepExpired(voucherRepo, outage.isActive(), portalRepo.tiers().associate { it.id to it.name })
                }
            )

            // watchPaths must be empty on Android: the default adds the working
            // directory and loads a filesystem watcher that Android does not support.
            server = embeddedServer(
                factory = CIO,
                port = PORT,
                host = "0.0.0.0",
                watchPaths = emptyList()
            ) {
                install(ContentNegotiation) { json(LocalStore.json) }
                configureRoutes()
            }
            server?.start(wait = false)
            ready = true
            Log.i(TAG, "Portal server started on port $PORT")
        } catch (t: Throwable) {
            lastError = t.toString() + "\n" + t.stackTraceToString().take(1200)
            ready = false
            Log.e(TAG, "Portal server failed to start", t)
        }
    }

    fun stop() {
        try { captive.stop() } catch (_: Exception) { }
        try { gate.stop() } catch (_: Exception) { }
        try { hotspot.stop() } catch (_: Exception) { }
        try { server?.stop(1000, 2000) } catch (_: Exception) { }
        ready = false
    }

    fun reloadAll() {
        portalRepo.reload()
        voucherRepo.reload()
        pay.reload()
        outage.reload()
        events.reload()
        sms.reload()
    }

    // ------------------------------------------------------------------ routing
    private fun Application.configureRoutes() {
        routing {
            // ---------- public portal API ----------
            get("/api/config") { call.respond(buildConfig(call.request.header("Host"))) }

            get("/api/status") {
                val ip = call.clientIp()
                val s = restoreSession(ip)
                call.respond(buildJsonObject {
                    put("authenticated", s != null)
                    put("expiresAt", s?.expiresAt)
                    put("voucher", s?.let { voucherRepo.getInfo(it.code) } ?: JsonNull)
                    put("outage", outage.status())
                })
            }

            post("/api/login") {
                val ip = call.clientIp()
                if (throttled("login:$ip", 5)) {
                    call.respond(HttpStatusCode.TooManyRequests, buildJsonObject { put("ok", false); put("error", "Too many attempts. Wait a minute.") })
                    return@post
                }
                val body = call.bodyObject()
                val code = (body.str("code") ?: "").trim()
                if (code.isEmpty()) {
                    call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("ok", false); put("error", "Enter a voucher code.") })
                    return@post
                }
                val deviceType = classify(call.request.header("User-Agent"))
                val r = voucherRepo.redeem(code, ip, deviceType)
                if (!r.ok || r.voucher == null) {
                    events.emit("security", "warning", "Wrong voucher code entered",
                        "From $ip: ${(r.error ?: "invalid code").trimEnd('.', ' ')}. Repeated attempts may be someone guessing codes.",
                        silent = true, dedupeKey = "badcode:$ip", dedupeMs = 10 * 60_000L)
                    call.respond(HttpStatusCode.Unauthorized, buildJsonObject { put("ok", false); put("error", r.error ?: "Invalid voucher code.") })
                    return@post
                }
                val v = r.voucher
                val expiresAt = v.expiresAt ?: (System.currentTimeMillis() + v.minutes * 60_000L)
                sessionManager.set(ip, Session(ip = ip, key = ip, code = r.code ?: code, expiresAt = expiresAt))
                outage.trackVoucher(r.code ?: code)
                events.emit("customers", "success", "Voucher redeemed",
                    "${tierLabel(v.tier)} \u00b7 ${r.code} \u00b7 phone ($ip)",
                    dedupeKey = "redeem:${r.code}", dedupeMode = "skip")
                val info = voucherRepo.getInfo(r.code)
                call.respond(buildJsonObject {
                    put("ok", true)
                    info?.forEach { (k, valEl) -> put(k, valEl) }
                    put("expiresAt", expiresAt)
                    put("code", r.code)
                    put("voucher", info ?: JsonNull)
                    put("outage", outage.status())
                })
            }

            post("/api/logout") {
                val ip = call.clientIp()
                sessionManager.get(ip)?.let { s ->
                    events.emit("customers", "info", "Customer logged out", "${s.code} \u00b7 $ip",
                        silent = true, dedupeKey = "logout:$ip", dedupeMs = 10 * 60_000L, dedupeMode = "skip")
                }
                sessionManager.remove(ip)
                call.respond(buildJsonObject { put("ok", true) })
            }

            post("/api/reconnect") { handleReconnect(call) }

            get("/api/my-devices") {
                val ip = call.clientIp()
                val session = restoreSession(ip)
                if (session == null) {
                    call.respond(HttpStatusCode.Unauthorized, buildJsonObject { put("ok", false); put("error", "Connect with your voucher first to manage its devices.") })
                    return@get
                }
                val devices = voucherRepo.getDevices(session.code)
                if (devices == null) {
                    call.respond(HttpStatusCode.NotFound, buildJsonObject { put("ok", false); put("error", "This package is no longer active.") })
                    return@get
                }
                val info = voucherRepo.getInfo(session.code)
                val tierId = info?.str("tier")
                call.respond(buildJsonObject {
                    put("ok", true); put("code", session.code); put("tier", tierId)
                    put("tierName", portalRepo.tiers().firstOrNull { it.id == tierId }?.name)
                    put("devices", JsonArray(devices.map { d ->
                        val out = LinkedHashMap<String, JsonElement>(d)
                        out["isCurrent"] = JsonPrimitive(d.str("key") == session.key)
                        JsonObject(out)
                    }))
                    put("maxDevices", VoucherRepository.MAX_DEVICES)
                    put("expiresAt", session.expiresAt)
                })
            }

            post("/api/my-devices/add") {
                val ip = call.clientIp()
                if (throttled("login:$ip", 5)) {
                    call.respond(HttpStatusCode.TooManyRequests, buildJsonObject { put("ok", false); put("error", "Too many attempts. Wait a minute.") })
                    return@post
                }
                if (classify(call.request.header("User-Agent")) == "mobile") {
                    call.respond(HttpStatusCode.Forbidden, buildJsonObject { put("ok", false); put("error", "Only a laptop or TV can be added as the companion device. A second phone needs its own package.") })
                    return@post
                }
                val code = (call.bodyObject().str("code") ?: "").trim()
                if (code.isEmpty()) {
                    call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("ok", false); put("error", "Enter the voucher code for your active package.") })
                    return@post
                }
                val info = voucherRepo.getInfo(code)
                val exp = info?.let { it["expiresAt"]?.let { e -> (e as? JsonPrimitive)?.content?.toLongOrNull() } }
                if (info == null || info["startedAt"] == null || info["startedAt"] is JsonNull || (exp ?: 0) <= System.currentTimeMillis()) {
                    call.respond(HttpStatusCode.Conflict, buildJsonObject { put("ok", false); put("error", "Use the voucher for a package that is already active on your phone.") })
                    return@post
                }
                val r = voucherRepo.redeem(code, ip, "other")
                if (!r.ok || r.voucher == null) {
                    call.respond(HttpStatusCode.Conflict, buildJsonObject { put("ok", false); put("error", r.error ?: "Could not add this device.") })
                    return@post
                }
                outage.trackVoucher(r.code ?: code)
                sessionManager.set(ip, Session(ip = ip, key = ip, code = r.code ?: code, expiresAt = r.voucher.expiresAt ?: 0L))
                call.respond(buildJsonObject {
                    put("ok", true); put("code", r.code)
                    put("devices", JsonArray(voucherRepo.getDevices(r.code) ?: emptyList()))
                    put("expiresAt", r.voucher.expiresAt)
                    put("voucher", voucherRepo.getInfo(r.code) ?: JsonNull)
                    put("outage", outage.status())
                })
            }

            post("/api/my-devices/add-tv") {
                val ip = call.clientIp()
                if (throttled("addtv:$ip", 8)) {
                    call.respond(HttpStatusCode.TooManyRequests, buildJsonObject { put("ok", false); put("error", "Too many attempts. Wait a minute.") })
                    return@post
                }
                val session = restoreSession(ip)
                if (session == null) {
                    call.respond(HttpStatusCode.Unauthorized, buildJsonObject { put("ok", false); put("error", "Connect with your package first, then add your TV.") })
                    return@post
                }
                val body = call.bodyObject()
                val m = Phone.mac(body.str("mac"))
                if (m == null) {
                    call.respond(HttpStatusCode.BadRequest, buildJsonObject {
                        put("ok", false); put("error", "That is not a valid MAC address. It has 12 letters and digits, like AA:BB:CC:DD:EE:FF. Find it in your TV's network settings.")
                    })
                    return@post
                }
                val label = (body.str("label") ?: "").replace(Regex("[\\u0000-\\u001f\\u007f<>]"), "").trim().take(30)
                val r = voucherRepo.addTvByMac(session.code, m, label)
                if (r.bool("ok") != true) {
                    call.respond(HttpStatusCode.Conflict, buildJsonObject { put("ok", false); put("error", r.str("error") ?: "Could not add this TV.") })
                    return@post
                }
                sessionManager.clearRevoked(m)
                events.emit("customers", "info", "TV registered by MAC address", "${label.ifBlank { m }} \u00b7 ${session.code}",
                    silent = true, dedupeKey = "tvadd:${session.code}:$m", dedupeMs = 60 * 60_000L, dedupeMode = "skip")
                val devices = voucherRepo.getDevices(session.code) ?: emptyList()
                call.respond(buildJsonObject {
                    put("ok", true); put("mac", m)
                    put("localAdmin", m.startsWith("0A") || m.startsWith("02"))
                    put("devices", JsonArray(devices.map { d ->
                        val out = LinkedHashMap<String, JsonElement>(d)
                        out["isCurrent"] = JsonPrimitive(d.str("key") == session.key)
                        JsonObject(out)
                    }))
                    put("maxDevices", VoucherRepository.MAX_DEVICES)
                })
            }

            post("/api/my-devices/remove") {
                val ip = call.clientIp()
                val session = restoreSession(ip)
                if (session == null) {
                    call.respond(HttpStatusCode.Unauthorized, buildJsonObject { put("ok", false); put("error", "Connect with your voucher first to manage its devices.") })
                    return@post
                }
                val key = call.bodyObject().str("key")
                if (key.isNullOrBlank() || key.length > 64) {
                    call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("ok", false); put("error", "Select a companion device to remove.") })
                    return@post
                }
                if (!voucherRepo.removeCompanion(session.code, key)) {
                    call.respond(HttpStatusCode.NotFound, buildJsonObject { put("ok", false); put("error", "That companion device is no longer on this package.") })
                    return@post
                }
                for (s in sessionManager.all()) {
                    if (s.code == session.code && s.key == key) sessionManager.remove(s.ip)
                }
                call.respond(buildJsonObject { put("ok", true); put("devices", JsonArray(voucherRepo.getDevices(session.code) ?: emptyList())) })
            }

            // ---------- M-Pesa STK Push (Courtney Tech) ----------
            post("/api/pay/start") {
                val ip = call.clientIp()
                if (throttled("pay:$ip", 4)) {
                    call.respond(HttpStatusCode.TooManyRequests, buildJsonObject { put("ok", false); put("message", "Too many attempts. Wait a minute.") })
                    return@post
                }
                val body = call.bodyObject()
                val tierId = body.str("tier")
                val phone = body.str("phone")
                if (portalRepo.payment().managedCourtney) {
                    call.respond(HttpStatusCode.ServiceUnavailable, buildJsonObject { put("ok", false); put("message", "Managed Courtney access is not available in SynthNetGo yet.") })
                    return@post
                }
                val r = withContext(Dispatchers.IO) {
                    pay.start(tierId, phone, ip, null, classify(call.request.header("User-Agent")))
                }
                call.respond(if (r.bool("ok") == true) HttpStatusCode.OK else HttpStatusCode.BadRequest, r)
            }

            get("/api/pay/status") {
                val ip = call.clientIp()
                val id = call.request.queryParameters["id"] ?: ""
                val r = withContext(Dispatchers.IO) {
                    pay.poll(id, ip, null, classify(call.request.header("User-Agent")))
                }
                call.respond(r)
            }

            post("/api/callbacks/courtneytech") {
                val body = call.bodyObject()
                val k = call.request.queryParameters["k"]
                val r = withContext(Dispatchers.IO) {
                    if (!pay.webhookKeyOk(k)) buildJsonObject { put("matched", false) } else pay.onCallback(body)
                }
                call.respond(buildJsonObject { put("ok", true); put("matched", r.bool("matched") == true) })
            }

            // ---------- legacy / simple endpoints ----------
            get("/api/vouchers") { call.respond(voucherRepo.list()) }
            post("/api/vouchers") {
                val body = call.bodyObject()
                val tierId = body.str("tier")
                val tier = portalRepo.tiers().firstOrNull { it.id == tierId }
                val code = body.str("code")?.trim()
                val minutes = body.int("minutes") ?: tier?.minutes ?: 60
                if (!code.isNullOrBlank()) {
                    val v = voucherRepo.addWithCode(code, minutes)
                    call.respond(v)
                } else {
                    val made = voucherRepo.create(tierId ?: "custom", minutes, 1)
                    call.respond(voucherRepo.getInfo(made.first()) ?: buildJsonObject { put("ok", true) })
                }
            }
            get("/api/sessions") { call.respond(sessionManager.all()) }
            get("/api/portal") { call.respond(portalRepo.raw()) }
            post("/api/portal") {
                val body = call.bodyObject()
                call.respond(portalRepo.patchPortal(body))
            }

            // ---------- uploaded images ----------
            get("/theme-bg") {
                val f = theme.backgroundFile()
                if (f == null) call.respond(HttpStatusCode.NotFound) else call.respondFile(f)
            }
            get("/brand-logo") {
                val f = theme.logoFile()
                if (f == null) call.respond(HttpStatusCode.NotFound) else call.respondFile(f)
            }
            get("/connect-sound") { call.respond(HttpStatusCode.NotFound) }

            // ---------- admin UI (local only) ----------
            route("/admin") {
                intercept(ApplicationCallPipeline.Plugins) {
                    if (!adminAllowed(call, requireToken = false)) finish()
                }
                get { call.respondFile(File(webDir, "admin-ui/index.html")) }
                get("/{file...}") {
                    val rel = call.parameters.getAll("file")?.joinToString("/") ?: ""
                    val dir = File(webDir, "admin-ui")
                    val f = File(dir, rel)
                    val inside = try { f.canonicalPath.startsWith(dir.canonicalPath + File.separator) } catch (_: Exception) { false }
                    if (inside && f.exists() && f.isFile) call.respondFile(f) else call.respond(HttpStatusCode.NotFound)
                }
            }

            // ---------- admin password setup and login (local only) ----------
            route("/api/admin-auth") {
                get("/status") {
                    if (!localOnly(call)) return@get
                    val given = call.request.header("x-admin-token") ?: ""
                    call.respond(buildJsonObject {
                        put("passwordSet", settings.hasAdminPassword)
                        put("recoveryCodeSet", settings.hasAdminRecoveryCode)
                        put("authenticated", adminSessionValid(given))
                    })
                }
                post("/setup") {
                    if (!localOnly(call)) return@post
                    if (settings.hasAdminPassword) {
                        call.respond(HttpStatusCode.Conflict, buildJsonObject { put("error", "An admin password is already set. Unlock with it.") })
                        return@post
                    }
                    val password = call.bodyObject().str("password") ?: ""
                    if (!validAdminPassword(password)) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", adminPasswordRule) })
                        return@post
                    }
                    settings.setAdminPassword(password)
                    adminSessions.clear()
                    settings.clearAdminSessions()
                    val recoveryCode = java.util.UUID.randomUUID().toString().replace("-", "").take(12).uppercase()
                    settings.setAdminRecoveryCode(recoveryCode)
                    call.respond(buildJsonObject { put("ok", true); put("token", newAdminSession()); put("recoveryCode", recoveryCode) })
                }
                post("/login") {
                    if (!localOnly(call)) return@post
                    val remote = call.request.local.remoteHost
                    if (throttled("adminlogin:$remote", 6)) {
                        call.respond(HttpStatusCode.TooManyRequests, buildJsonObject { put("error", "Too many attempts. Wait a minute.") })
                        return@post
                    }
                    if (!settings.hasAdminPassword) {
                        call.respond(HttpStatusCode.Conflict, buildJsonObject { put("needSetup", true); put("error", "Create an admin password first.") })
                        return@post
                    }
                    val password = call.bodyObject().str("password") ?: ""
                    if (!settings.verifyAdminPassword(password)) {
                        call.respond(HttpStatusCode.Unauthorized, buildJsonObject { put("error", "Wrong password.") })
                        return@post
                    }
                    call.respond(buildJsonObject { put("ok", true); put("token", newAdminSession()) })
                }
                post("/logout") {
                    if (!localOnly(call)) return@post
                    val given = call.request.header("x-admin-token") ?: ""
                    adminSessions.remove(given)
                    settings.removeAdminSession(given)
                    call.respond(buildJsonObject { put("ok", true) })
                }
                post("/reset") {
                    if (!localOnly(call)) return@post
                    val remote = call.request.local.remoteHost
                    if (throttled("adminreset:$remote", 6)) {
                        call.respond(HttpStatusCode.TooManyRequests, buildJsonObject { put("error", "Too many attempts. Wait a minute.") })
                        return@post
                    }
                    if (!settings.hasAdminPassword) {
                        call.respond(HttpStatusCode.Conflict, buildJsonObject { put("needSetup", true); put("error", "Create an admin password first.") })
                        return@post
                    }
                    val body = call.bodyObject()
                    val recoveryCode = (body.str("recoveryCode") ?: "").trim()
                    val newPassword = body.str("newPassword") ?: ""
                    if (recoveryCode.isEmpty()) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Enter your recovery code.") })
                        return@post
                    }
                    if (!settings.verifyAdminRecoveryCode(recoveryCode)) {
                        call.respond(HttpStatusCode.Unauthorized, buildJsonObject { put("error", "Recovery code is not correct.") })
                        return@post
                    }
                    if (!validAdminPassword(newPassword)) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", adminPasswordRule) })
                        return@post
                    }
                    settings.setAdminPassword(newPassword)
                    adminSessions.clear()
                    settings.clearAdminSessions()
                    call.respond(buildJsonObject { put("ok", true); put("token", newAdminSession()) })
                }
            }

            // ---------- admin API (local only + login session) ----------
            route("/api/admin") {
                intercept(ApplicationCallPipeline.Plugins) {
                    if (!adminAllowed(call, requireToken = true)) finish()
                }

                get("/clients") {
                    val now = System.currentTimeMillis()
                    val rows = sessionManager.all().filter { sessionManager.isAuthed(it.ip) }.map { s ->
                        buildJsonObject {
                            put("ip", s.ip)
                            if (Regex("^([0-9a-f]{2}-){5}[0-9a-f]{2}$", RegexOption.IGNORE_CASE).matches(s.key)) put("mac", s.key) else put("mac", JsonNull)
                            put("authenticated", true); put("code", s.code); put("expiresAt", s.expiresAt)
                        }
                    }.sortedByDescending { it.bool("authenticated") == true }
                    call.respond(buildJsonObject {
                        put("clients", JsonArray(rows))
                        put("now", now)
                        put("gate", gateJson())
                        put("outage", outage.status())
                    })
                }

                post("/revoke") {
                    val body = call.bodyObject()
                    val ip = body.str("ip") ?: ""
                    if (!Phone.isIpv4(ip)) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Bad IP.") })
                        return@post
                    }
                    val s = sessionManager.get(ip)
                    if (s == null) {
                        call.respond(HttpStatusCode.NotFound, buildJsonObject { put("error", "No active session for that IP.") })
                        return@post
                    }
                    sessionManager.revoke(ip)
                    if (body.bool("banVoucher") == true) voucherRepo.disable(s.code)
                    call.respond(buildJsonObject { put("ok", true) })
                }

                get("/vouchers") { call.respond(buildJsonObject { put("vouchers", JsonArray(voucherRepo.list(100))) }) }
                post("/vouchers") {
                    val body = call.bodyObject()
                    val tier = portalRepo.tiers().firstOrNull { it.id == body.str("tier") }
                    if (tier == null) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Unknown tier.") })
                        return@post
                    }
                    val count = (body.int("count") ?: 1).coerceIn(1, 200)
                    val rawPhone = (body.str("phone") ?: "").trim()
                    val phone = if (rawPhone.isNotEmpty()) Phone.norm(rawPhone) else null
                    if (rawPhone.isNotEmpty() && phone == null) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "That is not a valid Safaricom number (e.g. 0712345678).") })
                        return@post
                    }
                    if (phone != null && count != 1) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "To SMS a code, generate exactly 1 voucher.") })
                        return@post
                    }
                    val codes = voucherRepo.create(tier.id, tier.minutes, count, phone = phone)
                    var smsQueued = false
                    if (phone != null) {
                        smsQueued = try { notify.voucherCode(phone, codes[0], tier.id) != null } catch (_: Exception) { false }
                    }
                    call.respond(buildJsonObject {
                        put("tier", tier.id); put("codes", JsonArray(codes.map { JsonPrimitive(it) })); put("smsQueued", smsQueued)
                    })
                }

                post("/award") {
                    val body = call.bodyObject()
                    val tier = portalRepo.tiers().firstOrNull { it.id == body.str("tier") }
                    if (tier == null) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Unknown tier.") })
                        return@post
                    }
                    val type = if (body.str("deviceType") == "mobile") "mobile" else "other"
                    val target = (body.str("target") ?: "").trim()
                    val note = (body.str("note") ?: "").trim().takeIf { it.isNotEmpty() }
                    if (target.isEmpty()) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Enter a device IP (from Clients) or an M-Pesa number.") })
                        return@post
                    }
                    if (Phone.isIpv4(target)) {
                        val code = voucherRepo.create(tier.id, tier.minutes, 1, awarded = true, note = note).first()
                        val r = voucherRepo.redeem(code, target, type)
                        if (!r.ok || r.voucher == null) {
                            call.respond(HttpStatusCode.Conflict, buildJsonObject { put("error", r.error ?: "Could not award this package.") })
                            return@post
                        }
                        outage.trackVoucher(code)
                        sessionManager.set(target, Session(ip = target, key = target, code = code, expiresAt = r.voucher.expiresAt ?: 0L))
                        sessionManager.clearRevoked(target)
                        call.respond(buildJsonObject {
                            put("ok", true); put("code", code); put("expiresAt", r.voucher.expiresAt); put("activated", true)
                        })
                        return@post
                    }
                    val phone = Phone.norm(target)
                    if (phone == null) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "That doesn't look like an IP or a valid phone number (e.g. 0712345678).") })
                        return@post
                    }
                    val code = voucherRepo.create(tier.id, tier.minutes, 1, phone = phone, awarded = true, note = note).first()
                    val r = voucherRepo.redeem(code, "phone:$phone", type)
                    if (!r.ok || r.voucher == null) {
                        call.respond(HttpStatusCode.Conflict, buildJsonObject { put("error", r.error ?: "Could not award this package.") })
                        return@post
                    }
                    outage.trackVoucher(code)
                    val smsQueued = try { notify.award(phone, code, tier.id) != null } catch (_: Exception) { false }
                    call.respond(buildJsonObject {
                        put("ok", true); put("code", code); put("expiresAt", r.voucher.expiresAt)
                        put("activated", false); put("smsQueued", smsQueued)
                    })
                }

                get("/payments") {
                    call.respond(buildJsonObject {
                        put("enabled", pay.enabled())
                        put("payments", JsonArray(pay.list(50)))
                    })
                }
                get("/pay/accounts") {
                    try {
                        call.respond(withContext(Dispatchers.IO) { pay.accounts() })
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadGateway, buildJsonObject { put("error", e.message ?: "Could not load accounts.") })
                    }
                }
                post("/pay/credentials") {
                    val body = call.bodyObject()
                    val key = (body.str("apiKey") ?: "").trim()
                    val secret = (body.str("apiSecret") ?: "").trim()
                    val account = (body.str("accountId") ?: "").trim()
                    val printable = Regex("^[\\x20-\\x7E]+$")
                    if (key.isEmpty() || secret.isEmpty() || account.toLongOrNull() == null || (account.toLongOrNull() ?: 0) <= 0) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Enter the Courtney Tech API key, API secret, and a positive numeric payment account ID.") })
                        return@post
                    }
                    if (listOf(key, secret, account).any { !printable.matches(it) || it.contains('"') || it.contains('\\') }) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Credentials contain unsupported characters. Paste the values exactly as provided by Courtney Tech.") })
                        return@post
                    }
                    settings.courtneyKey = key
                    settings.courtneySecret = secret
                    settings.courtneyAccount = account
                    call.respond(buildJsonObject {
                        put("ok", true); put("enabled", pay.enabled())
                        put("message", "Courtney Tech credentials saved on this phone. Test the connection below.")
                    })
                }

                get("/update") {
                    call.respond(buildJsonObject {
                        put("currentVersion", "0.0.30")
                        put("latest", JsonNull); put("updateAvailable", false); put("unavailable", true)
                        put("message", "SynthNetGo updates are delivered as a new APK while the app is in testing.")
                        put("dataDirectory", "Your local SYNTHNET data is kept in the app's private storage during updates.")
                    })
                }

                get("/hotspot") { call.respond(hotspotSnapshot()) }
                post("/hotspot") {
                    val result = when (call.bodyObject().str("action")) {
                        "stop" -> {
                            captive.stop()
                            gate.stop()
                            hotspotSnapshot(withMessage(hotspot.stop(), "Paid hotspot is off. The payment gate is OFF. Auto sign-in page is OFF."))
                        }
                        "start" -> {
                            val started = hotspot.start()
                            if (started.bool("ok") != true) {
                                captive.stop()
                                gate.stop()
                                hotspotSnapshot(started)
                            } else {
                                val proxy = gate.start()
                                if (proxy.running) {
                                    val cap = try {
                                        captive.start(proxy.host, proxy.interfaceName)
                                    } catch (_: Exception) {
                                        null
                                    }
                                    val base = "Paid hotspot is on. The payment gate is ON. Unpaid clients have no internet."
                                    val message = if (cap?.running == true) {
                                        "$base Auto sign-in page is ON with root. Clients get the portal by themselves and must keep mobile data off."
                                    } else {
                                        val why = cap?.message ?: "Auto sign-in page is off. The redirect helper could not start."
                                        "$base $why"
                                    }
                                    hotspotSnapshot(withMessage(started, message))
                                } else {
                                    // Fail closed: never leave a hotspot running without its gate.
                                    captive.stop()
                                    try { hotspot.stop() } catch (_: Exception) { }
                                    gate.stop()
                                    hotspotSnapshot(buildJsonObject {
                                        put("ok", false); put("active", false); put("state", "off")
                                        put("message", "The paid hotspot did not start: ${proxy.message} No hotspot was left running.")
                                    })
                                }
                            }
                        }
                        else -> {
                            call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Bad action."); put("ok", false) })
                            return@post
                        }
                    }
                    call.respond(result)
                }

                get("/outage") { call.respond(outage.status()) }
                post("/outage") {
                    val body = call.bodyObject()
                    val action = body.str("action")
                    if (action != "start" && action != "resolve") {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Choose start or resolve.") })
                        return@post
                    }
                    val wantSms = body.bool("notify") != false
                    try {
                        if (action == "start") {
                            val st = outage.start()
                            val queued = if (wantSms) withContext(Dispatchers.IO) { notify.outageStarted() } else 0
                            call.respond(buildJsonObject {
                                put("active", true); put("startedAt", st["startedAt"]?.let { (it as? JsonPrimitive)?.content?.toLongOrNull() })
                                put("sms", buildJsonObject { put("queued", queued) })
                            })
                        } else {
                            val done = outage.resolve()
                            val id = done.str("id") ?: ""
                            val codes = (done["codes"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content } ?: emptyList()
                            val queued = if (wantSms) withContext(Dispatchers.IO) { notify.outageEnded(id, codes) } else 0
                            val out = LinkedHashMap<String, JsonElement>()
                            done.forEach { (k, v) -> out[k] = v }
                            out["sms"] = buildJsonObject { put("queued", queued) }
                            call.respond(JsonObject(out))
                        }
                    } catch (e: Exception) {
                        val msg = e.message ?: "Outage action failed."
                        val status = if (Regex("already active|no active outage|already in progress", RegexOption.IGNORE_CASE).containsMatchIn(msg)) HttpStatusCode.Conflict else HttpStatusCode.InternalServerError
                        call.respond(status, buildJsonObject { put("error", msg) })
                    }
                }

                // ---------- portal content ----------
                get("/portal") {
                    call.respond(buildJsonObject {
                        put("portal", portalRepo.raw()); put("templates", ThemeService.TEMPLATES)
                    })
                }
                post("/portal") {
                    val body = call.bodyObject()
                    val patch = LinkedHashMap<String, JsonElement>()
                    body.obj("brand")?.let { b ->
                        val out = LinkedHashMap<String, JsonElement>()
                        b.str("name")?.let { n ->
                            if (n.trim().isEmpty()) {
                                call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Brand name cannot be empty.") })
                                return@post
                            }
                            out["name"] = JsonPrimitive(n.trim().take(60))
                        }
                        b.str("tagline")?.let { out["tagline"] = JsonPrimitive(it.trim().take(120)) }
                        if (out.isNotEmpty()) patch["brand"] = JsonObject(out)
                    }
                    body.obj("payment")?.let { p ->
                        val out = LinkedHashMap<String, JsonElement>()
                        p.str("method")?.let { out["method"] = JsonPrimitive(it.trim().take(40)) }
                        p.str("till")?.let { out["till"] = JsonPrimitive(it.trim().take(20)) }
                        p.str("accountName")?.let { out["accountName"] = JsonPrimitive(it.trim().take(60)) }
                        p.str("supportPhone")?.let { out["supportPhone"] = JsonPrimitive(it.trim().take(20)) }
                        p["instructions"]?.let { ins ->
                            (ins as? JsonArray)?.let { arr ->
                                out["instructions"] = JsonArray(arr.mapNotNull { (it as? JsonPrimitive)?.content?.trim()?.take(200)?.takeIf { s -> s.isNotEmpty() } }.take(10).map { JsonPrimitive(it) })
                            }
                        }
                        if (out.isNotEmpty()) patch["payment"] = JsonObject(out)
                    }
                    body["tiers"]?.let { tiersEl ->
                        val arr = tiersEl as? JsonArray
                        if (arr == null || arr.isEmpty()) {
                            call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "At least one package is required.") })
                            return@post
                        }
                        val ids = mutableSetOf<String>()
                        val out = mutableListOf<JsonElement>()
                        for (item in arr) {
                            val t = item as? JsonObject ?: continue
                            val id = t.str("id") ?: ""
                            if (!Regex("^[a-z0-9][a-z0-9_-]{0,31}$", RegexOption.IGNORE_CASE).matches(id)) {
                                call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Bad package id \"$id\" (letters/numbers/_/- only).") })
                                return@post
                            }
                            if (!ids.add(id)) {
                                call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Duplicate package id \"$id\".") })
                                return@post
                            }
                            val name = (t.str("name") ?: "").trim()
                            if (name.isEmpty()) {
                                call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Package \"$id\" needs a name.") })
                                return@post
                            }
                            val price = t.str("priceKsh")?.toDoubleOrNull() ?: 0.0
                            if (!price.isFinite() || price <= 0 || price != Math.floor(price) || price > Int.MAX_VALUE) {
                                call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Package \"$id\" needs a whole-number price in KSh above 0.") })
                                return@post
                            }
                            val mins = t.str("minutes")?.toIntOrNull() ?: 0
                            if (mins <= 0) {
                                call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Package \"$id\" needs a whole-number duration in minutes above 0.") })
                                return@post
                            }
                            out.add(buildJsonObject {
                                put("id", id); put("name", name.take(60)); put("priceKsh", Math.round(price)); put("minutes", mins)
                                t.str("note")?.takeIf { it.isNotBlank() }?.let { put("note", it.trim().take(60)) }
                                t.str("badge")?.takeIf { it.isNotBlank() }?.let { put("badge", it.trim().take(20)) }
                                t.int("dataCapGB")?.let { put("dataCapGB", it) }
                            })
                        }
                        patch["tiers"] = JsonArray(out)
                    }
                    if (patch.isEmpty()) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Nothing to save.") })
                        return@post
                    }
                    val saved = portalRepo.patchPortal(JsonObject(patch))
                    call.respond(buildJsonObject { put("ok", true); put("portal", saved) })
                }
                post("/logo") {
                    try {
                        call.respond(withContext(Dispatchers.IO) { theme.saveLogo(call.bodyObject().str("dataUrl")) })
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", e.message ?: "Could not save the logo.") })
                    }
                }
                post("/logo/clear") { call.respond(theme.clearLogo()) }

                // ---------- theme ----------
                get("/theme") { call.respond(theme.adminOverview()) }
                post("/theme") {
                    try {
                        val saved = theme.saveTheme(call.bodyObject())
                        val cal = java.util.Calendar.getInstance()
                        call.respond(buildJsonObject {
                            put("ok", true)
                            put("theme", saved["theme"] ?: JsonNull)
                            put("resolved", saved["resolved"] ?: JsonNull)
                            put("today", "%04d-%02d-%02d".format(cal.get(java.util.Calendar.YEAR), cal.get(java.util.Calendar.MONTH) + 1, cal.get(java.util.Calendar.DAY_OF_MONTH)))
                        })
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", e.message ?: "Could not save the theme.") })
                    }
                }
                post("/theme/background") {
                    try {
                        call.respond(withContext(Dispatchers.IO) { theme.saveBackground(call.bodyObject().str("dataUrl")) })
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", e.message ?: "Could not save the background.") })
                    }
                }
                post("/theme/background/clear") { call.respond(theme.clearBackground()) }

                // ---------- greeting ----------
                get("/greeting") { call.respond(greeting.adminOverview()) }
                post("/greeting") {
                    try {
                        call.respond(buildJsonObject { put("ok", true); put("greeting", greeting.save(call.bodyObject())) })
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", e.message ?: "Could not save the greeting.") })
                    }
                }
                post("/greeting/reset") { call.respond(buildJsonObject { put("ok", true); put("greeting", greeting.reset()) }) }

                // ---------- reconnect setting ----------
                get("/reconnect") {
                    call.respond(buildJsonObject {
                        put("phones", reconnectSetting()); put("effective", reconnectEffective())
                        put("modes", JsonArray(listOf("auto", "sms", "number", "off").map { JsonPrimitive(it) }))
                        put("smsConfigured", sms.configured())
                    })
                }
                post("/reconnect") {
                    val mode = call.bodyObject().str("phones")
                    if (mode == null || !listOf("auto", "sms", "number", "off").contains(mode)) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Choose one of: auto, sms, number, off") })
                        return@post
                    }
                    portalRepo.patchPortal(buildJsonObject { put("reconnect", buildJsonObject { put("phones", mode) }) })
                    call.respond(buildJsonObject { put("ok", true); put("phones", reconnectSetting()); put("effective", reconnectEffective()) })
                }

                // ---------- sound ----------
                get("/sound") {
                    call.respond(buildJsonObject {
                        put("sound", soundState())
                        put("presets", JsonArray(listOf("chime", "ding", "pop", "custom").map { JsonPrimitive(it) }))
                        put("maxUploadKb", 512)
                    })
                }
                post("/sound") {
                    try {
                        val b = call.bodyObject()
                        val cur = soundState()
                        val next = LinkedHashMap<String, JsonElement>()
                        cur.forEach { (k, v) -> next[k] = v }
                        b.bool("enabled")?.let { next["enabled"] = JsonPrimitive(it) }
                        b.str("preset")?.let { p ->
                            if (!listOf("chime", "ding", "pop", "custom").contains(p)) throw IllegalArgumentException("Unknown sound preset.")
                            next["preset"] = JsonPrimitive(p)
                        }
                        (b["volume"] as? JsonPrimitive)?.content?.toDoubleOrNull()?.let { v ->
                            if (v < 0 || v > 1) throw IllegalArgumentException("Volume must be between 0 and 1.")
                            next["volume"] = JsonPrimitive(v)
                        }
                        portalRepo.patchPortal(buildJsonObject { put("sound", JsonObject(next)) })
                        call.respond(buildJsonObject { put("ok", true); put("sound", soundState()) })
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", e.message ?: "Could not save the sound.") })
                    }
                }
                post("/sound/clear") {
                    portalRepo.patchPortal(buildJsonObject {
                        put("sound", buildJsonObject { put("preset", "chime"); put("customUrl", JsonNull) })
                    })
                    call.respond(buildJsonObject { put("ok", true); put("sound", soundState()) })
                }
                post("/sound/upload") {
                    call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Custom sound upload is not available on this device yet.") })
                }

                // ---------- notification bell ----------
                get("/notifications") {
                    val q = call.request.queryParameters
                    val limit = q["limit"]?.toIntOrNull() ?: 50
                    val before = q["before"]?.toLongOrNull() ?: 0
                    val category = q["category"]
                    val unread = q["unread"] == "1"
                    val list = events.list(limit = limit, beforeRev = before, category = category, unread = unread)
                    val out = LinkedHashMap<String, JsonElement>()
                    list.forEach { (k, v) -> out[k] = v }
                    events.overview().forEach { (k, v) -> out[k] = v }
                    call.respond(JsonObject(out))
                }
                get("/notifications/poll") {
                    val since = call.request.queryParameters["since"]?.toLongOrNull() ?: 0
                    val list = events.list(limit = 30, sinceRev = since)
                    val out = LinkedHashMap<String, JsonElement>()
                    out["counts"] = events.counts()
                    list.forEach { (k, v) -> out[k] = v }
                    call.respond(JsonObject(out))
                }
                post("/notifications/read") {
                    val b = call.bodyObject()
                    val ids = (b["ids"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content?.toLongOrNull() }
                    val marked = events.markRead(ids, b.bool("all") == true, b.str("category"))
                    call.respond(buildJsonObject { put("ok", true); put("marked", marked); put("counts", events.counts()) })
                }
                post("/notifications/seen") {
                    events.markSeen()
                    call.respond(buildJsonObject { put("ok", true); put("counts", events.counts()) })
                }
                post("/notifications/clear") {
                    val removed = events.clear(if (call.bodyObject().str("scope") == "all") "all" else "read")
                    call.respond(buildJsonObject { put("ok", true); put("removed", removed); put("counts", events.counts()) })
                }
                post("/notifications/prefs") {
                    try {
                        val muted = (call.bodyObject()["muted"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content } ?: emptyList()
                        events.setMuted(muted)
                        call.respond(buildJsonObject { put("ok", true); put("prefs", events.prefs()) })
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", e.message ?: "Unknown notification category.") })
                    }
                }

                // ---------- income and finance ----------
                get("/income") {
                    val q = call.request.queryParameters
                    val days = q["days"]?.toIntOrNull() ?: 30
                    val manual = q["manual"] == "1"
                    val date = q["date"]
                    try {
                        call.respond(income.report(days, manual, date))
                    } catch (e: Exception) {
                        Log.e(TAG, "income report failed", e)
                        call.respond(HttpStatusCode.InternalServerError, buildJsonObject { put("error", "Could not build the income report.") })
                    }
                }
                get("/finance") { call.respond(buildJsonObject { put("finance", finance.toJson(finance.get())) }) }
                post("/finance") {
                    try {
                        call.respond(buildJsonObject { put("ok", true); put("finance", finance.toJson(finance.setRates(call.bodyObject()))) })
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", e.message ?: "Could not save costs.") })
                    }
                }
                post("/finance/expense") {
                    try {
                        val b = call.bodyObject()
                        call.respond(buildJsonObject {
                            put("ok", true); put("finance", finance.toJson(finance.addExpense(b.str("date"), b.str("label"), b["amountKsh"])))
                        })
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", e.message ?: "Could not add the expense.") })
                    }
                }
                delete("/finance/expense/{id}") {
                    try {
                        val id = call.parameters["id"] ?: ""
                        call.respond(buildJsonObject { put("ok", true); put("finance", finance.toJson(finance.removeExpense(id))) })
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", e.message ?: "Could not remove the expense.") })
                    }
                }

                // ---------- SMS (Olympus / OTS) ----------
                get("/sms/status") { call.respond(notify.overview()) }
                post("/sms/credentials") {
                    val b = call.bodyObject()
                    val token = b.str("token")?.trim() ?: ""
                    val sender = b.str("senderId")?.trim() ?: ""
                    try {
                        if (token.isNotEmpty()) {
                            if (!Regex("^[\\x21-\\x7E]{10,200}$").matches(token) || token.contains('"') || token.contains('\\'))
                                throw IllegalArgumentException("That does not look like an API token. Copy it from Olympus > Developers > Reveal token.")
                            settings.otsToken = token
                        }
                        if (sender.isNotEmpty()) {
                            if (!Regex("^(\\+?\\d{7,15}|[A-Za-z0-9 ]{1,11})$").matches(sender))
                                throw IllegalArgumentException("Sender ID: up to 11 letters/numbers, or a phone number with country code.")
                            settings.otsSender = sender
                        }
                        call.respond(notify.overview())
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", e.message ?: "Could not save SMS credentials.") })
                    }
                }
                post("/sms/settings") {
                    try {
                        notify.saveSettings(call.bodyObject())
                        call.respond(notify.overview())
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", e.message ?: "Could not save SMS settings.") })
                    }
                }
                post("/sms/preview") { call.respond(notify.preview(call.bodyObject().str("template") ?: "")) }
                post("/sms/test-connection") {
                    call.respond(withContext(Dispatchers.IO) { sms.testConnection() })
                }
                post("/sms/test-send") {
                    val phone = Phone.norm(call.bodyObject().str("phone"))
                    if (phone == null) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Enter a valid Kenyan number, e.g. 0712345678.") })
                        return@post
                    }
                    if (!sms.configured()) {
                        call.respond(HttpStatusCode.Conflict, buildJsonObject { put("error", "Save your API token and sender ID first.") })
                        return@post
                    }
                    val brand = portalRepo.brand().name.ifBlank { "WiFi" }
                    val text = notify.render("{brand}: test message from your hotspot dashboard. SMS is working.", mapOf("brand" to brand))
                    val r = withContext(Dispatchers.IO) { sms.rawSend(listOf(phone), text) }
                    if (!r.ok) call.respond(HttpStatusCode.BadGateway, buildJsonObject { put("error", r.error ?: "SMS failed.") })
                    else call.respond(buildJsonObject { put("ok", true) })
                }
                get("/sms/log") {
                    val q = call.request.queryParameters
                    val limit = (q["limit"]?.toIntOrNull() ?: 100).coerceIn(1, 500)
                    call.respond(buildJsonObject {
                        put("log", sms.list(limit, q["status"]))
                        put("stats", sms.stats())
                    })
                }
                post("/sms/log/{id}/retry") {
                    val id = call.parameters["id"] ?: ""
                    if (sms.retry(id)) call.respond(buildJsonObject { put("ok", true) })
                    else call.respond(HttpStatusCode.Conflict, buildJsonObject { put("error", "Only failed or cancelled messages can be retried.") })
                }
                post("/sms/log/{id}/cancel") {
                    val id = call.parameters["id"] ?: ""
                    if (sms.cancel(id)) call.respond(buildJsonObject { put("ok", true) })
                    else call.respond(HttpStatusCode.Conflict, buildJsonObject { put("error", "Only waiting messages can be cancelled.") })
                }
                post("/sms/audience") {
                    try {
                        val b = call.bodyObject()
                        val numbers = when (val n = b["numbers"]) {
                            is JsonArray -> n.joinToString("\n") { (it as? JsonPrimitive)?.content ?: "" }
                            is JsonPrimitive -> n.content
                            else -> ""
                        }
                        val a = notify.audience(b.str("audience") ?: "all", numbers, b.int("days") ?: 0)
                        val phones = (a["phones"] as? JsonArray)?.size ?: 0
                        val m = sms.measure(notify.render(b.str("message") ?: "", emptyMap()))
                        val out = LinkedHashMap<String, JsonElement>()
                        out["count"] = JsonPrimitive(phones)
                        a.forEach { (k, v) -> if (k != "phones") out[k] = v }
                        out["encoding"] = JsonPrimitive(m.encoding)
                        out["length"] = JsonPrimitive(m.length)
                        out["segments"] = JsonPrimitive(m.segments)
                        out["units"] = JsonPrimitive(m.segments * phones)
                        call.respond(JsonObject(out))
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", e.message ?: "Could not build the audience.") })
                    }
                }
                post("/sms/broadcast") {
                    try {
                        val res = withContext(Dispatchers.IO) { notify.broadcast(call.bodyObject()) }
                        val out = LinkedHashMap<String, JsonElement>()
                        out["ok"] = JsonPrimitive(true)
                        res.forEach { (k, v) -> out[k] = v }
                        call.respond(JsonObject(out))
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", e.message ?: "Could not send the broadcast.") })
                    }
                }

                // ---------- recovery backups ----------
                get("/backups") {
                    call.respond(buildJsonObject {
                        put("backups", backup.list())
                        put("retain", 5)
                    })
                }
                post("/backups") {
                    try {
                        val res = withContext(Dispatchers.IO) { backup.createSnapshot("manual") }
                        call.respond(if (res.bool("ok") == true) HttpStatusCode.OK else HttpStatusCode.InternalServerError, res)
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.InternalServerError, buildJsonObject { put("ok", false); put("error", e.message ?: "backup_failed") })
                    }
                }
                post("/backups/restore") {
                    val id = call.bodyObject().str("snapshotId") ?: ""
                    try {
                        val res = withContext(Dispatchers.IO) { backup.restoreSnapshot(id) }
                        reloadAll()
                        call.respond(buildJsonObject {
                            res.forEach { (k, v) -> put(k, v) }
                            put("reloaded", true)
                        })
                    } catch (e: Exception) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("ok", false); put("error", e.message ?: "restore_failed") })
                    }
                }

                post("/security/password") {
                    val body = call.bodyObject()
                    val current = body.str("currentPassword") ?: ""
                    val next = body.str("newPassword") ?: ""
                    if (!settings.verifyAdminPassword(current)) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", "Current password is not correct.") })
                        return@post
                    }
                    if (!validAdminPassword(next)) {
                        call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("error", adminPasswordRule) })
                        return@post
                    }
                    settings.setAdminPassword(next)
                    val keep = call.request.header("x-admin-token") ?: ""
                    adminSessions.keys.retainAll(setOf(keep))
                    settings.keepAdminSessions(setOf(keep))
                    call.respond(buildJsonObject { put("ok", true) })
                }

                post("/security/recovery/regenerate") {
                    val code = java.util.UUID.randomUUID().toString().replace("-", "").take(12).uppercase()
                    settings.setAdminRecoveryCode(code)
                    call.respond(buildJsonObject { put("ok", true); put("recoveryCode", code) })
                }
            }

            // ---------- portal pages and static assets ----------
            get("/login") { call.respondFile(File(webDir, "public/index.html")) }
            get("/my-devices") { call.respondFile(File(webDir, "public/index.html")) }

            // Common OS captive-portal probe paths. Handle them directly so an unpaid client
            // gets the portal even if the catch-all fallback route is not reached.
            val captiveProbePaths = listOf(
                "/generate_204", "/gen_204", "/hotspot-detect.html", "/library/test/success.html",
                "/connecttest.txt", "/ncsi.txt", "/canonical.html"
            )
            for (probePath in captiveProbePaths) {
                get(probePath) { handleCaptiveProbe(call, probePath) }
            }

            staticFiles("/", File(webDir, "public"), "index.html")

            // ---------- captive portal fallback ----------
            route("{...}") {
                handle {
                    val ip = call.clientIp()
                    if (sessionManager.isAuthed(ip)) {
                        call.respondText("Not found", ContentType.Text.Plain, HttpStatusCode.NotFound)
                    } else {
                        // Root mode sends client HTTP probes here. Use the absolute portal address so
                        // the client leaves the probe host and opens the real sign-in page.
                        val host = gate.host()
                        if (host.isNotEmpty()) {
                            call.respondRedirect("http://$host:$PORT/login", permanent = false)
                        } else {
                            call.respondRedirect("/login", permanent = false)
                        }
                    }
                }
            }
        }
    }

    // ------------------------------------------------------------------ helpers
    private suspend fun handleCaptiveProbe(call: ApplicationCall, path: String) {
        val normalized = path.trimEnd('/').lowercase()
        val ip = call.clientIp()
        val session = try { restoreSession(ip) } catch (_: Exception) { null }
        val noCache = {
            call.response.headers.append("Cache-Control", "no-store, no-cache, must-revalidate, private, max-age=0")
            call.response.headers.append("Pragma", "no-cache")
            call.response.headers.append("Expires", "0")
        }
        if (session != null) {
            noCache()
            when (normalized) {
                "/generate_204", "/gen_204" -> call.respond(HttpStatusCode.NoContent)
                "/hotspot-detect.html", "/library/test/success.html" ->
                    call.respondText("<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>", ContentType.Text.Html)
                "/connecttest.txt" -> call.respondText("Microsoft Connect Test", ContentType.Text.Plain)
                "/ncsi.txt" -> call.respondText("Microsoft NCSI", ContentType.Text.Plain)
                "/canonical.html" -> call.respondText("<meta http-equiv=\"refresh\" content=\"0;url=about:blank\">", ContentType.Text.Html)
                else -> call.respond(HttpStatusCode.NoContent)
            }
            return
        }
        noCache()
        val host = gate.host()
        val target = if (host.isNotEmpty()) "http://$host:$PORT/login" else "/login"
        call.respondRedirect(target, permanent = false)
    }

    private fun gateAllows(ip: String): Boolean = try { restoreSession(ip) != null } catch (_: Exception) { false }

    // Gate state shared by the admin dashboard, the portal and the public config.
    private fun gateJson(): JsonObject {
        val hs = hotspot.status()
        val hotspotOn = hs.bool("active") == true
        val gs = gate.status()
        val on = hotspotOn && gs.running
        val reason = when {
            on -> ""
            !hotspotOn -> "Hotspot is off. Start the paid hotspot to turn the gate ON."
            else -> gs.message.ifBlank { "The gate proxy is not running. Stop the paid hotspot, then start it again." }
        }
        return buildJsonObject {
            put("active", on); put("enforced", on); put("reason", reason)
            put("proxyHost", gs.host)
            put("proxyPort", gs.port)
            put("portalUrl", if (gs.host.isNotEmpty()) "http://${gs.host}:$PORT/login" else "")
            put("connections", gs.activeConnections)
        }
    }

    private fun withMessage(base: JsonObject, message: String): JsonObject = buildJsonObject {
        base.forEach { (k, v) -> if (k != "message") put(k, v) }
        put("message", message)
    }

    private fun hotspotSnapshot(base: JsonObject = hotspot.status()): JsonObject {
        val g = gateJson()
        val cap = captive.status()
        return buildJsonObject {
            base.forEach { (k, v) -> put(k, v) }
            put("gate", g)
            put("proxyHost", g.str("proxyHost") ?: "")
            put("proxyPort", g.int("proxyPort") ?: GateProxy.PORT)
            put("portalUrl", g.str("portalUrl") ?: "")
            put("captive", buildJsonObject {
                put("active", cap.running)
                put("root", cap.root)
                put("message", cap.message)
            })
        }
    }

    private fun ApplicationCall.clientIp(): String {
        val forwarded = request.header("X-Forwarded-For")
        if (!forwarded.isNullOrBlank()) return forwarded.split(",").first().trim()
        return request.local.remoteHost.removePrefix("::ffff:")
    }

    private suspend fun ApplicationCall.bodyObject(): JsonObject {
        val text = try { receiveText() } catch (_: Exception) { "" }
        if (text.isBlank()) return JsonObject(emptyMap())
        return try { LocalStore.json.parseToJsonElement(text) as? JsonObject ?: JsonObject(emptyMap()) } catch (_: Exception) { JsonObject(emptyMap()) }
    }

    private fun classify(userAgent: String?): String {
        val ua = userAgent ?: return "other"
        return if (Regex("Mobile|Android|iPhone|iPad", RegexOption.IGNORE_CASE).containsMatchIn(ua)) "mobile" else "other"
    }

    private fun tierLabel(id: String?): String = portalRepo.tiers().firstOrNull { it.id == id }?.name ?: (id ?: "")

    private fun throttled(key: String, max: Int): Boolean {
        val now = System.currentTimeMillis()
        val cur = throttles[key]
        val entry = if (cur == null || cur.second < now) Pair(0, now + 60_000L) else cur
        val next = entry.first + 1
        throttles[key] = Pair(next, entry.second)
        return next > max
    }

    private fun restoreSession(ip: String): Session? {
        if (sessionManager.isAuthed(ip)) return sessionManager.get(ip)
        val found = voucherRepo.findActiveByDevice(ip) ?: return null
        if (sessionManager.isRevoked(ip)) return null
        sessionManager.set(ip, Session(ip = ip, key = ip, code = found.first, expiresAt = found.second.expiresAt ?: 0L))
        return sessionManager.get(ip)
    }

    private fun reconnectSetting(): String {
        val m = portalRepo.raw().obj("reconnect")?.str("phones")
        return if (m != null && listOf("auto", "sms", "number", "off").contains(m)) m else "auto"
    }

    private fun reconnectEffective(): String {
        val m = reconnectSetting()
        return when (m) {
            "auto" -> if (sms.configured()) "sms" else "number"
            "sms" -> if (sms.configured()) "sms" else "off"
            else -> m
        }
    }

    private fun soundState(): JsonObject {
        val s = portalRepo.raw().obj("sound") ?: JsonObject(emptyMap())
        return buildJsonObject {
            put("enabled", s.bool("enabled") ?: false)
            put("preset", s.str("preset") ?: "chime")
            put("volume", (s["volume"] as? JsonPrimitive)?.content?.toDoubleOrNull() ?: 0.5)
            put("customUrl", s.str("customUrl"))
        }
    }

    private fun buildConfig(requestHost: String? = null): JsonObject {
        val p = portalRepo.raw()
        val managed = portalRepo.payment().managedCourtney
        val ns = notify.settings()
        val receipts = sms.configured() && ns.bool("enabled") != false && ns.obj("purchase")?.bool("enabled") != false
        val resolved = theme.resolve(p)
        val themeOut = LinkedHashMap<String, JsonElement>()
        resolved.forEach { (k, v) -> themeOut[k] = v }
        themeOut["animations"] = JsonPrimitive(p.obj("theme")?.bool("animations") != false)
        val portalHost = when {
            !requestHost.isNullOrBlank() -> requestHost.substringBefore(':').trim().ifBlank { gate.host().ifBlank { "localhost" } }
            gate.host().isNotBlank() -> gate.host()
            else -> "localhost"
        }
        return buildJsonObject {
            put("brand", LocalStore.json.encodeToJsonElement(com.synthnetgo.data.Brand.serializer(), portalRepo.brand()))
            put("payment", LocalStore.json.encodeToJsonElement(com.synthnetgo.data.Payment.serializer(), portalRepo.payment()))
            put("tiers", LocalStore.json.encodeToJsonElement(kotlinx.serialization.builtins.ListSerializer(com.synthnetgo.data.Tier.serializer()), portalRepo.tiers()))
            put("payments", buildJsonObject { put("enabled", pay.enabled() || managed); put("managedCourtney", managed) })
            put("greeting", greeting.publicConfig())
            put("sound", soundState())
            put("reconnect", buildJsonObject { put("phones", reconnectEffective()) })
            put("sms", buildJsonObject { put("receipts", receipts) })
            put("theme", JsonObject(themeOut))
            put("portalUrl", "http://$portalHost:$PORT/login")
            put("gate", gateJson())
        }
    }

    private fun hashReconnect(salt: String, code: String): String =
        MessageDigest.getInstance("SHA-256").digest((salt + ":" + code).toByteArray()).joinToString("") { "%02x".format(it) }

    private suspend fun handleReconnect(call: ApplicationCall) {
        val ip = call.clientIp()
        if (throttled("reconnect:$ip", 8)) {
            call.respond(HttpStatusCode.TooManyRequests, buildJsonObject { put("ok", false); put("message", "Too many attempts. Wait a minute.") })
            return
        }
        val isMobile = classify(call.request.header("User-Agent")) == "mobile"
        val mode = reconnectEffective()
        if (isMobile && mode == "off") {
            call.respond(HttpStatusCode.Forbidden, buildJsonObject { put("ok", false); put("message", "Phone-number reconnect is for a laptop or TV companion only. Use the voucher code on a phone.") })
            return
        }
        val body = call.bodyObject()
        val msisdn = Phone.norm(body.str("phone"))
        if (msisdn == null) {
            call.respond(HttpStatusCode.BadRequest, buildJsonObject { put("ok", false); put("message", "Enter a valid Safaricom number, e.g. 0712345678.") })
            return
        }
        val hit = voucherRepo.findByPhone(msisdn)
        if (hit == null) {
            call.respond(HttpStatusCode.NotFound, buildJsonObject { put("ok", false); put("message", "No package was found for this phone number.") })
            return
        }
        when (hit.str("status")) {
            "expired" -> {
                call.respond(HttpStatusCode.Gone, buildJsonObject { put("ok", false); put("message", "The package for this phone number has expired.") })
                return
            }
            "disabled" -> {
                call.respond(HttpStatusCode.Forbidden, buildJsonObject { put("ok", false); put("message", "This package has been disabled. Please contact support.") })
                return
            }
        }
        val code = hit.str("code") ?: ""
        val key = ip
        if (isMobile) {
            val devices = voucherRepo.getDevices(code) ?: emptyList()
            val bound = devices.any { it.str("key") == key }
            if (!bound && mode == "sms") {
                if (!sms.configured()) {
                    call.respond(HttpStatusCode.ServiceUnavailable, buildJsonObject { put("ok", false); put("message", "SMS verification is not available right now. Please use your voucher code or contact support.") })
                    return
                }
                val given = body.str("code")
                if (given.isNullOrBlank()) {
                    val now = System.currentTimeMillis()
                    val recent = (reconnectSends[msisdn] ?: mutableListOf()).filter { now - it < 15 * 60_000L }.toMutableList()
                    val pending = reconnectPending[msisdn]
                    if (pending != null && now - pending.sentAt < 45_000L) {
                        val wait = Math.ceil((45_000L - (now - pending.sentAt)) / 1000.0).toInt()
                        call.respond(buildJsonObject {
                            put("ok", false); put("needCode", true); put("wait", wait); put("resendIn", wait)
                            put("message", "A code was just sent. You can ask for another in $wait seconds.")
                        })
                        return
                    }
                    if (recent.size >= 3) {
                        call.respond(HttpStatusCode.TooManyRequests, buildJsonObject { put("ok", false); put("message", "Too many codes requested for this number. Please wait 15 minutes or use your voucher code.") })
                        return
                    }
                    val oneTime = String.format("%06d", random.nextInt(1_000_000))
                    val brand = portalRepo.brand().name.ifBlank { "WiFi" }
                    val sent = withContext(Dispatchers.IO) {
                        sms.sendNow("otp", listOf(msisdn), "$brand: your reconnect code is $oneTime. It expires in 5 minutes. Do not share it.", "Reconnect verification code (hidden)")
                    }
                    if (!sent.ok) {
                        call.respond(HttpStatusCode.ServiceUnavailable, buildJsonObject { put("ok", false); put("message", "We could not send the SMS code right now. Please try again, or use your voucher code.") })
                        return
                    }
                    val salt = ByteArray(8).also { random.nextBytes(it) }.joinToString("") { "%02x".format(it) }
                    reconnectPending[msisdn] = ReconnectCode(salt, hashReconnect(salt, oneTime), now + 5 * 60_000L, 0, now)
                    recent.add(now); reconnectSends[msisdn] = recent
                    call.respond(buildJsonObject {
                        put("ok", false); put("needCode", true); put("masked", Phone.maskLocal(msisdn))
                        put("resendIn", 45); put("message", "We sent a 6-digit code to ${Phone.maskLocal(msisdn)}. Enter it below.")
                    })
                    return
                }
                val p = reconnectPending[msisdn]
                val clean = given.replace(Regex("\\D"), "")
                var checkError: String? = null
                if (p == null || p.exp < System.currentTimeMillis()) {
                    reconnectPending.remove(msisdn)
                    checkError = "That code has expired. Request a new one."
                } else {
                    p.tries++
                    if (p.tries > 5) {
                        reconnectPending.remove(msisdn)
                        checkError = "Too many wrong attempts. Request a new code."
                    } else if (clean.length != 6 || !MessageDigest.isEqual(hashReconnect(p.salt, clean).toByteArray(), p.hash.toByteArray())) {
                        checkError = "That code is not right. ${5 - p.tries} ${if (5 - p.tries == 1) "try" else "tries"} left."
                    }
                }
                if (checkError != null) {
                    events.emit("security", "warning", "Wrong reconnect codes entered",
                        "For ${Phone.maskLocal(msisdn)} from $ip. Repeated attempts may mean someone is trying to take over a package.",
                        silent = true, dedupeKey = "badotp:$msisdn", dedupeMs = 15 * 60_000L)
                    call.respond(HttpStatusCode.Unauthorized, buildJsonObject { put("ok", false); put("needCode", true); put("message", checkError) })
                    return
                }
                reconnectPending.remove(msisdn)
            }
            val (ok, replacedKey) = voucherRepo.rebindMobile(code, key)
            if (!ok) {
                call.respond(HttpStatusCode.Conflict, buildJsonObject { put("ok", false); put("message", "This package cannot be linked to another device. Check its device limit or contact support.") })
                return
            }
            if (replacedKey != null) {
                for (s in sessionManager.all()) if (s.code == code && s.key == replacedKey) sessionManager.remove(s.ip)
            }
        } else {
            val (ok, replacedKey) = voucherRepo.rebind(code, key, "other")
            if (!ok) {
                call.respond(HttpStatusCode.Conflict, buildJsonObject { put("ok", false); put("message", "This package cannot be linked to another device. Check its device limit or contact support.") })
                return
            }
            if (replacedKey != null) {
                for (s in sessionManager.all()) if (s.code == code && s.key == replacedKey) sessionManager.remove(s.ip)
            }
        }
        outage.trackVoucher(code)
        val exp = hit["expiresAt"]?.let { (it as? JsonPrimitive)?.content?.toLongOrNull() } ?: 0L
        sessionManager.set(ip, Session(ip = ip, key = key, code = code, expiresAt = exp))
        sessionManager.clearRevoked(key)
        events.emit("customers", "success", "Customer reconnected by phone number",
            "${tierLabel(hit.str("tier"))} \u00b7 ${Phone.maskLocal(msisdn)} \u00b7 ${if (isMobile) "phone" else "laptop/TV"} \u00b7 $code",
            dedupeKey = "reconn:$code:$key", dedupeMs = 30 * 60_000L, dedupeMode = "skip")
        val info = voucherRepo.getInfo(code)
        val out = LinkedHashMap<String, JsonElement>()
        out["ok"] = JsonPrimitive(true)
        out["message"] = JsonPrimitive(if (isMobile) "Welcome back! Your phone is connected to your package." else "Your laptop or TV has been successfully linked to your package.")
        hit.forEach { (k, v) -> out[k] = v }
        info?.forEach { (k, v) -> out[k] = v }
        out["expiresAt"] = JsonPrimitive(exp)
        out["voucher"] = info ?: JsonNull
        out["outage"] = outage.status()
        call.respond(JsonObject(out))
    }

    private val adminPasswordRule = "Use 8-128 characters. Quotes, backslashes, and leading/trailing spaces are not allowed."

    private fun validAdminPassword(password: String): Boolean =
        password.length in 8..128 && password == password.trim() &&
            Regex("^[\\x20-\\x7E]+$").matches(password) &&
            !password.contains('"') && !password.contains('\\')

    private fun newAdminSession(): String {
        val b = ByteArray(32)
        random.nextBytes(b)
        val token = b.joinToString("") { "%02x".format(it) }
        val exp = System.currentTimeMillis() + 12 * 60 * 60_000L
        adminSessions[token] = exp
        settings.saveAdminSession(token, exp)
        return token
    }

    private fun adminSessionValid(token: String): Boolean {
        if (token.isEmpty()) return false
        val exp = adminSessions[token] ?: settings.adminSessionExpiry(token)
        if (exp == null) return false
        if (exp < System.currentTimeMillis()) {
            adminSessions.remove(token)
            settings.removeAdminSession(token)
            return false
        }
        adminSessions[token] = exp
        return true
    }

    private suspend fun localOnly(call: ApplicationCall): Boolean {
        val forwarded = call.request.header("X-Forwarded-For") ?: call.request.header("CF-Connecting-IP") ?: call.request.header("X-Real-IP")
        val remote = call.request.local.remoteHost.removePrefix("::ffff:")
        val local = remote == "127.0.0.1" || remote == "::1" || remote == "localhost"
        if (forwarded != null || !local) {
            call.respond(HttpStatusCode.Forbidden, buildJsonObject { put("error", "Admin is only available from this phone.") })
            return false
        }
        return true
    }

    private suspend fun adminAllowed(call: ApplicationCall, requireToken: Boolean): Boolean {
        if (!localOnly(call)) return false
        if (!requireToken) return true
        val given = call.request.header("x-admin-token") ?: ""
        if (!adminSessionValid(given)) {
            call.respond(HttpStatusCode.Unauthorized, buildJsonObject { put("error", "Admin session expired. Enter your password again.") })
            return false
        }
        return true
    }

    companion object {
        const val PORT = 8080
        private const val TAG = "SynthNetGo"
    }
}
