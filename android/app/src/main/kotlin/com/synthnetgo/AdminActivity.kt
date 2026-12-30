package com.synthnetgo

import android.Manifest
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.net.VpnService
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.synthnetgo.data.NativeNotifications
import com.synthnetgo.server.PortalServer
import com.synthnetgo.service.PortalVpnService
import com.synthnetgo.util.bool
import com.synthnetgo.util.obj
import com.synthnetgo.util.str
import org.json.JSONObject
import java.io.File
import java.net.NetworkInterface
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class AdminActivity : ComponentActivity() {
    private val vpnPrepareLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == RESULT_OK) {
            PortalVpnService.start(this)
        }
    }

    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        requestNotificationPermissionIfNeeded()
    }

    private val notificationPermissionLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) refreshNativeNotifications()
        sendPhoneNotificationState()
    }

    private var webView: WebView? = null
    private var splashView: View? = null
    private var splashShownAt = 0L
    private var splashHidden = false
    private var adminPageReady = false
    private var openBellPending = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val web = WebView(this)
        webView = web
        web.setBackgroundColor(Color.parseColor("#020617"))
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.loadWithOverviewMode = true
        web.settings.useWideViewPort = true
        web.addJavascriptInterface(SynthNative(this), "SynthNative")
        web.webChromeClient = WebChromeClient()
        web.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                val isAdmin = url?.contains("127.0.0.1") == true && url.contains("/admin")
                revealSplash(isAdmin)
                if (isAdmin) onAdminPageReady()
            }
        }
        val root = FrameLayout(this)
        root.setBackgroundColor(Color.parseColor("#07111f"))
        root.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        splashView = buildSplash()
        splashShownAt = System.currentTimeMillis()
        root.addView(splashView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)

        handleLaunchIntent(intent)
        requestHotspotPermissionIfNeeded()
        if (hasHotspotPermissions()) requestNotificationPermissionIfNeeded()

        val app = application as SynthNetGoApp
        val adminUrl = "http://127.0.0.1:${PortalServer.PORT}/admin"
        Thread {
            val deadline = System.currentTimeMillis() + 8000
            while (!app.server.ready && app.server.lastError == null && System.currentTimeMillis() < deadline) {
                try { Thread.sleep(150) } catch (_: InterruptedException) { break }
            }
            runOnUiThread {
                if (app.server.ready) {
                    web.loadUrl(adminUrl)
                } else {
                    val err = (app.server.lastError ?: "The server is still starting. Wait a moment.")
                        .replace("&", "&amp;").replace("<", "&lt;")
                    web.loadDataWithBaseURL(
                        null,
                        "<html><body style='background:#020617;color:#e2e8f0;font-family:sans-serif;padding:24px'>" +
                            "<h2>Admin is not ready</h2><p>$err</p>" +
                            "<button style='padding:12px 20px;border-radius:12px;background:#22d3ee;border:0;font-weight:700' " +
                            "onclick='location.href=\"$adminUrl\"'>Try again</button>" +
                            "</body></html>",
                        "text/html", "utf-8", null
                    )
                }
            }
        }.start()
    }

    override fun onResume() {
        super.onResume()
        refreshNativeNotifications()
        if (adminPageReady) {
            sendHotspotRefresh()
            sendPhoneNotificationState()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleLaunchIntent(intent)
        if (adminPageReady) {
            webView?.postDelayed({ openBellFromNative() }, 250)
        }
    }

    fun requestVpnStart() {
        val prepared: Intent? = VpnService.prepare(this)
        if (prepared != null) vpnPrepareLauncher.launch(prepared) else {
            PortalVpnService.start(this)
        }
    }

    fun stopVpn() {
        PortalVpnService.stop(this)
    }

    fun openWifiSettings() {
        try {
            startActivity(Intent(Settings.ACTION_WIFI_SETTINGS))
        } catch (_: Exception) { }
    }

    fun openHotspotSettings() {
        val intents = listOf(
            Intent("android.settings.WIFI_HOTSPOT"),
            Intent("com.android.settings.Settings\$WifiHotspotActivity"),
            Intent("android.settings.TETHER_SETTINGS"),
            Intent("com.android.settings.TetherSettings"),
            Intent("com.android.settings.Settings\$TetherSettingsActivity"),
            Intent(Settings.ACTION_WIRELESS_SETTINGS),
            Intent(Settings.ACTION_SETTINGS)
        )
        for (i in intents) {
            try {
                startActivity(i)
                return
            } catch (_: Exception) { }
        }
    }

    fun openInternetSettings() {
        val intents = listOf(
            Intent("android.settings.panel.action.INTERNET_CONNECTIVITY"),
            Intent(Settings.ACTION_WIRELESS_SETTINGS),
            Intent(Settings.ACTION_SETTINGS)
        )
        for (i in intents) {
            try { startActivity(i); return } catch (_: Exception) { }
        }
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    // Splash image shown while the dashboard loads.
    private fun buildSplash(): View {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.parseColor("#07111f"))
            setPadding(dp(32), dp(32), dp(32), dp(32))
        }
        val logo = ImageView(this).apply {
            setImageResource(R.drawable.splash_logo)
            scaleType = ImageView.ScaleType.FIT_CENTER
            contentDescription = "SynthNetGo logo"
        }
        box.addView(logo, LinearLayout.LayoutParams(dp(132), dp(132)))
        val title = TextView(this).apply {
            text = "SynthNetGo"
            setTextColor(Color.parseColor("#f1f8ff"))
            textSize = 27f
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
        }
        box.addView(title, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(18) })
        val sub = TextView(this).apply {
            text = "Share internet. Earn money."
            setTextColor(Color.parseColor("#8fa6bb"))
            textSize = 14f
            gravity = Gravity.CENTER
        }
        box.addView(sub, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(6) })
        return box
    }

    // Keep the splash image for a short moment, then fade it out.
    private fun revealSplash(isAdmin: Boolean) {
        val s = splashView ?: return
        if (splashHidden) return
        val elapsed = System.currentTimeMillis() - splashShownAt
        val minShow = if (isAdmin) 1100L else 0L
        val delay = (minShow - elapsed).coerceAtLeast(0L)
        s.postDelayed({
            val v = splashView ?: return@postDelayed
            if (splashHidden) return@postDelayed
            splashHidden = true
            v.animate().alpha(0f).setDuration(280).withEndAction {
                v.visibility = View.GONE
                if (splashView === v) splashView = null
            }.start()
        }, delay)
    }

    private fun onAdminPageReady() {
        if (adminPageReady) return
        adminPageReady = true
        // Do not auto-start the phone's normal hotspot. It shares internet without the gate.
        // The operator starts the paid hotspot from the dashboard so the gate is always on.
        webView?.postDelayed({ sendHotspotRefresh() }, 500)
        webView?.postDelayed({ sendPhoneNotificationState() }, 600)
        webView?.postDelayed({ openBellFromNative() }, 900)
    }

    // ---------- Phone notifications (status bar, heads-up cards, badge count) ----------

    private fun notificationPrefs() = getSharedPreferences("synthnetgo", Context.MODE_PRIVATE)

    private fun refreshNativeNotifications() {
        try { (application as SynthNetGoApp).server.nativeNotifs.refresh() } catch (_: Exception) { }
    }

    private fun handleLaunchIntent(intent: Intent?) {
        if (intent?.getBooleanExtra(NativeNotifications.EXTRA_OPEN_NOTIFICATIONS, false) != true) return
        val eventId = intent.getLongExtra(NativeNotifications.EXTRA_READ_EVENT_ID, -1L)
        openBellPending = true
        intent.removeExtra(NativeNotifications.EXTRA_OPEN_NOTIFICATIONS)
        intent.removeExtra(NativeNotifications.EXTRA_READ_EVENT_ID)
        if (eventId > 0) {
            try { (application as SynthNetGoApp).server.nativeNotifs.markEventRead(eventId) } catch (_: Exception) { }
        }
    }

    private fun openBellFromNative() {
        if (!openBellPending || !adminPageReady) return
        openBellPending = false
        val js = "window.SynthAdmin && window.SynthAdmin.notifications && window.SynthAdmin.notifications.open && window.SynthAdmin.notifications.open()"
        try { webView?.evaluateJavascript(js, null) } catch (_: Exception) { }
    }

    private fun sendPhoneNotificationState() {
        val js = "window.__synthPhoneNotifChanged && window.__synthPhoneNotifChanged()"
        try { webView?.evaluateJavascript(js, null) } catch (_: Exception) { }
    }

    fun hasNotificationPermission(): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return false
        return NotificationManagerCompat.from(this).areNotificationsEnabled()
    }

    fun phoneNotificationState(): String =
        if (hasNotificationPermission() && !NativeNotifications.channelBlocked(this)) "on" else "off"

    // Called by the dashboard "Send test notification" button.
    fun sendTestNotification() {
        if (!hasNotificationPermission() || NativeNotifications.channelBlocked(this)) {
            requestPhoneNotifications()
            return
        }
        try { (application as SynthNetGoApp).server.nativeNotifs.sendTest() } catch (_: Exception) { }
    }

    // First dashboard open asks once. Android 13+ needs this runtime permission for status bar alerts.
    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (hasNotificationPermission()) return
        val prefs = notificationPrefs()
        if (prefs.getBoolean("notif_asked", false)) return
        prefs.edit().putBoolean("notif_asked", true).apply()
        notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    // Called by the dashboard notification settings row.
    fun requestPhoneNotifications() {
        if (hasNotificationPermission()) {
            openPhoneNotificationSettings()
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val prefs = notificationPrefs()
            val asked = prefs.getBoolean("notif_asked", false)
            if (!asked || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) {
                prefs.edit().putBoolean("notif_asked", true).apply()
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                return
            }
        }
        openPhoneNotificationSettings()
    }

    fun openPhoneNotificationSettings() {
        try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))
            }
            startActivity(intent)
        } catch (_: Exception) {
            try { startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))) } catch (_: Exception) { }
        }
    }

    private fun sendHotspotRefresh() {
        runOnUiThread {
            try { webView?.evaluateJavascript("window.__synthRefresh && window.__synthRefresh()", null) } catch (_: Exception) { }
        }
    }

    // ---------- Phone hotspot status, security and internet source (reflection for hidden APIs) ----------

    // Wi-Fi hotspot (Soft AP) state: 13 on, 12 starting, 11 off, 10 stopping, 14 failed, -1 unknown.
    private fun wifiApState(): Int {
        return try {
            val wifi = getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return -1
            (wifi.javaClass.getMethod("getWifiApState").invoke(wifi) as? Int) ?: -1
        } catch (_: Throwable) { -1 }
    }

    private fun connectivityTethering(): Boolean? {
        return try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return null
            cm.javaClass.getMethod("isActiveNetworkTethering").invoke(cm) as? Boolean
        } catch (_: Throwable) { null }
    }

    private fun apInterfaceUp(): Boolean = try {
        var found = false
        val nis = NetworkInterface.getNetworkInterfaces()
        while (nis != null && nis.hasMoreElements()) {
            val nif = nis.nextElement()
            if (!nif.isUp || nif.isLoopback) continue
            val n = nif.name.lowercase()
            val looksAp = n.startsWith("ap") || n.startsWith("uap") || n.contains("softap") || n.contains("swlan")
            if (looksAp && nif.inetAddresses.hasMoreElements()) { found = true; break }
        }
        found
    } catch (_: Throwable) { false }

    // 1 = hotspot on, 0 = hotspot off, -1 = could not detect.
    private fun readHotspotOn(): Int {
        val ap = wifiApState()
        if (ap == 12 || ap == 13) return 1
        if (ap == 10 || ap == 11 || ap == 14) return 0
        connectivityTethering()?.let { return if (it) 1 else 0 }
        if (apInterfaceUp()) return 1
        return -1
    }

    // What internet connection this phone uses now: wifi, mobile, ethernet, none or unknown.
    private fun internetSource(): String {
        return try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return "unknown"
            val net = cm.activeNetwork
            val caps = if (net != null) cm.getNetworkCapabilities(net) else null
            when {
                caps == null -> "none"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "mobile"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> {
                    var result = "unknown"
                    for (n in cm.allNetworks) {
                        val c = cm.getNetworkCapabilities(n) ?: continue
                        if (c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) continue
                        if (c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) result = "wifi"
                        else if (c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) && result != "wifi") result = "mobile"
                        else if (c.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) && result == "unknown") result = "ethernet"
                    }
                    result
                }
                !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) -> "none"
                else -> "unknown"
            }
        } catch (_: Throwable) { "unknown" }
    }

    // Best address for clients on this phone's hotspot: the gate listener, then Wi-Fi.
    fun portalIpAddress(): String {
        val gateHost = try { (application as SynthNetGoApp).server.gate.host() } catch (_: Throwable) { "" }
        return gateHost.ifEmpty { wifiIpAddress() }
    }

    fun isWifiEnabled(): Boolean {
        val wifi = getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return false
        return try { wifi.isWifiEnabled } catch (_: Exception) { false }
    }

    fun wifiIpAddress(): String {
        val wifi = getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return ""
        val ip = try { wifi.connectionInfo?.ipAddress ?: 0 } catch (_: Exception) { 0 }
        if (ip == 0) return ""
        return String.format("%d.%d.%d.%d", ip and 0xff, (ip shr 8) and 0xff, (ip shr 16) and 0xff, (ip shr 24) and 0xff)
    }

    // Phone hotspot name, password and security type. Many phones hide these; the operator can type them.
    // security: 0 open, 1 WPA2, 2 WPA2/WPA3, 3 WPA3, 4/5 enhanced open, -1 unknown.
    private fun readSoftAp(): Triple<String, String, Int> {
        return try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return Triple("", "", -1)
            val wifi = getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return Triple("", "", -1)
            val cfg = wifi.javaClass.getMethod("getSoftApConfiguration").invoke(wifi) ?: return Triple("", "", -1)
            var ssid = try { cfg.javaClass.getMethod("getSsid").invoke(cfg) as? String ?: "" } catch (_: Throwable) { "" }
            if (ssid.isEmpty()) {
                try { ssid = cfg.javaClass.getMethod("getWifiSsid").invoke(cfg)?.toString() ?: "" } catch (_: Throwable) { }
            }
            val pass = try { cfg.javaClass.getMethod("getPassphrase").invoke(cfg) as? String ?: "" } catch (_: Throwable) { "" }
            val sec = try { (cfg.javaClass.getMethod("getSecurityType").invoke(cfg) as? Int) ?: -1 } catch (_: Throwable) { -1 }
            Triple(ssid.trim('"'), pass, sec)
        } catch (_: Throwable) { Triple("", "", -1) }
    }

    // One JSON snapshot for the dashboard: on/off, security, internet source and paid hotspot state.
    fun phoneHotspotInfo(): String {
        val (ssid, pass, sec) = readSoftAp()
        val on = readHotspotOn()
        val wifiOn = isWifiEnabled()
        val info = JSONObject()
        info.put("on", if (on == -1) JSONObject.NULL else on == 1)
        info.put("known", on != -1)
        info.put("ssid", ssid)
        info.put("password", pass)
        info.put("security", sec)
        info.put("source", internetSource())
        info.put("wifiOn", wifiOn)
        // Paid hotspot state. When the app's own hotspot is on, it owns the name, password and gate.
        try {
            val srv = (application as SynthNetGoApp).server
            val hs = srv.hotspot.status()
            val gs = srv.gate.status()
            fun hsText(key: String): String = (hs[key] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: ""
            val paidOn = hsText("active") == "true"
            val paid = JSONObject()
            paid.put("active", paidOn)
            paid.put("gateOn", paidOn && gs.running)
            paid.put("ssid", hsText("ssid"))
            paid.put("password", hsText("password"))
            paid.put("host", if (gs.running) gs.host else "")
            paid.put("port", com.synthnetgo.server.GateProxy.PORT)
            val cap = hs.obj("captive")
            paid.put("captiveOn", cap?.bool("active") == true)
            paid.put("captiveRoot", cap?.bool("root") == true)
            paid.put("captiveMessage", cap?.str("message") ?: "")
            info.put("paid", paid)
            if (paidOn) {
                info.put("on", true)
                info.put("known", true)
                info.put("ssid", hsText("ssid"))
                info.put("password", hsText("password"))
                info.put("security", hsText("security").toIntOrNull()?.takeIf { it >= 0 } ?: 1)
            }
        } catch (_: Throwable) { }
        return info.toString()
    }

    // ---------- App update (sense a new release and install the APK) ----------

    fun appVersion(): String = try { BuildConfig.VERSION_NAME } catch (_: Throwable) { "0.0.0" }

    private fun updateDir(): File = File(cacheDir, "updates").apply { if (!exists()) mkdirs() }

    fun updateApkFile(): File = File(updateDir(), "synthnetgo-update.apk")

    fun canInstallPackages(): Boolean = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) packageManager.canRequestPackageInstalls() else true
    } catch (_: Throwable) { false }

    fun requestInstallPermission() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            }
        } catch (_: Exception) { }
    }

    fun checkAppUpdate() {
        Thread {
            val json = try {
                checkAppUpdateSync()
            } catch (t: Throwable) {
                org.json.JSONObject().put("current", appVersion()).put("error", t.toString()).toString()
            }
            val quoted = try { org.json.JSONObject.quote(json) } catch (_: Throwable) { "\"\"" }
            val js = "window.__synthUpdateCheckResult && window.__synthUpdateCheckResult($quoted)"
            runOnUiThread { try { webView?.evaluateJavascript(js, null) } catch (_: Exception) { } }
        }.start()
    }

    private fun checkAppUpdateSync(): String {
        val current = appVersion()
        val result = org.json.JSONObject()
        result.put("current", current)
        result.put("latest", org.json.JSONObject.NULL)
        result.put("updateAvailable", false)
        var problem = ""
        // 1. GitHub API. It gives release notes and the exact APK name.
        var latest: org.json.JSONObject? = null
        try {
            val (code, text) = httpGetText("https://api.github.com/repos/anonymikey/SYNTHNET-DESKTOP/releases?per_page=30", current, "application/vnd.github+json")
            if (code in 200..299) latest = latestFromApiJson(text)
            else problem = "GitHub API returned HTTP $code"
        } catch (t: Throwable) {
            problem = "Release check failed: $t"
        }
        // 2. Fallback: the release page redirect has no API rate limit.
        if (latest == null) {
            try {
                latest = latestFromReleaseRedirect(current)
            } catch (t: Throwable) {
                if (problem.isEmpty()) problem = "Release check failed: $t"
            }
        }
        if (latest != null) {
            val ver = latest.optString("version", "")
            val url = latest.optString("downloadUrl", "")
            result.put("latest", latest)
            result.put("updateAvailable", compareVersions(ver, current) > 0 && url.isNotEmpty())
            result.put("releaseUrl", latest.optString("releaseUrl", ""))
        } else {
            // Never report "up to date" when the check did not work.
            result.put("error", problem.ifEmpty { "No SynthNetGo release was found." })
        }
        return result.toString()
    }

    private fun httpGetText(url: String, current: String, accept: String): Pair<Int, String> {
        val conn = java.net.URL(url).openConnection() as java.net.HttpURLConnection
        try {
            conn.requestMethod = "GET"
            conn.connectTimeout = 10000
            conn.readTimeout = 15000
            conn.setRequestProperty("Accept", accept)
            conn.setRequestProperty("User-Agent", "SynthNetGo/$current")
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() } ?: ""
            return code to text
        } finally {
            conn.disconnect()
        }
    }

    private fun latestFromApiJson(text: String): org.json.JSONObject? {
        val arr = org.json.JSONArray(text)
        var best: org.json.JSONObject? = null
        var bestTime = 0L
        for (i in 0 until arr.length()) {
            val r = arr.optJSONObject(i) ?: continue
            val tag = r.optString("tag_name", "")
            if (!tag.startsWith("synthnetgo-v", ignoreCase = true)) continue
            if (r.optBoolean("draft", false)) continue
            val published = r.optString("published_at", r.optString("created_at", ""))
            val t = try { java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", java.util.Locale.US).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }.parse(published)?.time ?: 0L } catch (_: Throwable) { 0L }
            if (best == null || t > bestTime) { bestTime = t; best = r }
        }
        val bestRelease = best ?: return null
        val tag = bestRelease.optString("tag_name", "")
        val assets = bestRelease.optJSONArray("assets")
        var apkUrl = ""
        var apkName = ""
        var apkSize = 0L
        if (assets != null) {
            for (i in 0 until assets.length()) {
                val a = assets.optJSONObject(i) ?: continue
                val name = a.optString("name", "")
                if (name.endsWith(".apk", ignoreCase = true)) {
                    apkUrl = a.optString("browser_download_url", "")
                    apkName = name
                    apkSize = a.optLong("size", 0)
                    break
                }
            }
        }
        if (apkUrl.isEmpty()) return null
        val latestObj = org.json.JSONObject()
        latestObj.put("version", tag.removePrefix("synthnetgo-v").removePrefix("v"))
        latestObj.put("tag", tag)
        latestObj.put("name", bestRelease.optString("name", tag))
        latestObj.put("publishedAt", bestRelease.optString("published_at", ""))
        latestObj.put("notes", bestRelease.optString("body", "").take(4000))
        latestObj.put("downloadUrl", apkUrl)
        latestObj.put("fileName", apkName)
        latestObj.put("size", apkSize)
        latestObj.put("releaseUrl", bestRelease.optString("html_url", "https://github.com/anonymikey/SYNTHNET-DESKTOP/releases/tag/$tag"))
        return latestObj
    }

    private fun latestFromReleaseRedirect(current: String): org.json.JSONObject? {
        val base = "https://github.com/anonymikey/SYNTHNET-DESKTOP/releases/latest"
        val conn = java.net.URL(base).openConnection() as java.net.HttpURLConnection
        val location: String
        try {
            conn.requestMethod = "GET"
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 10000
            conn.readTimeout = 15000
            conn.setRequestProperty("User-Agent", "SynthNetGo/$current")
            if (conn.responseCode !in 300..399) return null
            location = conn.getHeaderField("Location") ?: return null
        } finally {
            conn.disconnect()
        }
        val resolved = java.net.URL(java.net.URL(base), location).toString()
        val tag = resolved.substringAfter("/releases/tag/", "").substringBefore("?").substringBefore("#")
        if (!tag.startsWith("synthnetgo-v", ignoreCase = true)) return null
        val apkUrl = "https://github.com/anonymikey/SYNTHNET-DESKTOP/releases/download/$tag/app-debug.apk"
        val size = apkSizeOrNull(apkUrl, current) ?: return null
        val latestObj = org.json.JSONObject()
        latestObj.put("version", tag.removePrefix("synthnetgo-v").removePrefix("v"))
        latestObj.put("tag", tag)
        latestObj.put("name", tag)
        latestObj.put("publishedAt", "")
        latestObj.put("notes", "")
        latestObj.put("downloadUrl", apkUrl)
        latestObj.put("fileName", "app-debug.apk")
        latestObj.put("size", size)
        latestObj.put("releaseUrl", "https://github.com/anonymikey/SYNTHNET-DESKTOP/releases/tag/$tag")
        return latestObj
    }

    private fun apkSizeOrNull(url: String, current: String): Long? {
        val conn = java.net.URL(url).openConnection() as java.net.HttpURLConnection
        try {
            conn.requestMethod = "GET"
            conn.instanceFollowRedirects = true
            conn.connectTimeout = 10000
            conn.readTimeout = 15000
            conn.setRequestProperty("User-Agent", "SynthNetGo/$current")
            conn.setRequestProperty("Range", "bytes=0-0")
            val code = conn.responseCode
            if (code !in 200..299) return null
            val total = conn.getHeaderField("Content-Range")?.substringAfter('/', "")?.trim()?.toLongOrNull()
            if (total != null && total > 0) return total
            val len = conn.contentLengthLong
            return if (code == 200 && len > 0) len else null
        } finally {
            conn.disconnect()
        }
    }

    private fun compareVersions(a: String, b: String): Int {
        val pa = a.split('.').map { it.filter { c -> c.isDigit() }.toIntOrNull() ?: 0 }
        val pb = b.split('.').map { it.filter { c -> c.isDigit() }.toIntOrNull() ?: 0 }
        val n = maxOf(pa.size, pb.size)
        for (i in 0 until n) {
            val x = pa.getOrElse(i) { 0 }
            val y = pb.getOrElse(i) { 0 }
            if (x != y) return x - y
        }
        return 0
    }

    fun downloadUpdate(url: String) {
        if (url.isBlank()) { sendUpdateError("No download link for this release."); return }
        Thread {
            try {
                sendUpdateStatus("Downloading update…")
                val conn = java.net.URL(url).openConnection() as java.net.HttpURLConnection
                conn.connectTimeout = 15000
                conn.readTimeout = 30000
                conn.instanceFollowRedirects = true
                conn.setRequestProperty("User-Agent", "SynthNetGo/" + appVersion())
                val total = conn.contentLengthLong
                val input = conn.inputStream
                val file = updateApkFile()
                file.parentFile?.mkdirs()
                if (file.exists()) file.delete()
                val out = java.io.FileOutputStream(file)
                val buf = ByteArray(8192)
                var downloaded = 0L
                var read: Int
                while (input.read(buf).also { read = it } != -1) {
                    out.write(buf, 0, read)
                    downloaded += read
                    if (total > 0) {
                        val pct = ((downloaded * 100) / total).toInt()
                        sendUpdateProgress(pct, downloaded, total)
                    }
                }
                out.flush(); out.close(); input.close(); conn.disconnect()
                sendUpdateReady(file.absolutePath, downloaded)
            } catch (t: Throwable) {
                sendUpdateError(t.message ?: "Download failed.")
            }
        }.start()
    }

    fun installUpdate() {
        runOnUiThread {
            try {
                val file = updateApkFile()
                if (!file.exists() || file.length() == 0L) { sendUpdateError("Download the update first."); return@runOnUiThread }
                if (!canInstallPackages()) { requestInstallPermission(); sendUpdateError("Allow SynthNetGo to install apps, then tap Install again."); return@runOnUiThread }
                val uri = try {
                    androidx.core.content.FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
                } catch (t: Throwable) {
                    sendUpdateError("Could not prepare the update file. Download it again."); return@runOnUiThread
                }
                val intent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(uri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                try {
                    startActivity(intent)
                } catch (t: Throwable) {
                    sendUpdateError("No app can open the installer. Install the downloaded APK from your files app."); return@runOnUiThread
                }
                sendUpdateStatus("Opened the installer. Follow the prompts to finish the update.")
            } catch (t: Throwable) {
                sendUpdateError(t.message ?: "Could not open the installer.")
            }
        }
    }

    private fun sendUpdateStatus(message: String) {
        val js = "window.__synthUpdateStatus && window.__synthUpdateStatus(${org.json.JSONObject.quote(message)})"
        runOnUiThread { try { webView?.evaluateJavascript(js, null) } catch (_: Exception) { } }
    }
    private fun sendUpdateProgress(pct: Int, downloaded: Long, total: Long) {
        val js = "window.__synthUpdateProgress && window.__synthUpdateProgress($pct, $downloaded, $total)"
        runOnUiThread { try { webView?.evaluateJavascript(js, null) } catch (_: Exception) { } }
    }
    private fun sendUpdateReady(path: String, size: Long) {
        val js = "window.__synthUpdateReady && window.__synthUpdateReady(${org.json.JSONObject.quote(path)}, $size)"
        runOnUiThread { try { webView?.evaluateJavascript(js, null) } catch (_: Exception) { } }
    }
    private fun sendUpdateError(message: String) {
        val js = "window.__synthUpdateError && window.__synthUpdateError(${org.json.JSONObject.quote(message)})"
        runOnUiThread { try { webView?.evaluateJavascript(js, null) } catch (_: Exception) { } }
    }

    private fun neededHotspotPermissions(): Array<String> {
        val list = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) list.add(Manifest.permission.NEARBY_WIFI_DEVICES)
        list.add(Manifest.permission.ACCESS_FINE_LOCATION)
        list.add(Manifest.permission.ACCESS_COARSE_LOCATION)
        return list.toTypedArray()
    }

    fun hasHotspotPermissions(): Boolean =
        neededHotspotPermissions().all { ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED }

    private fun requestHotspotPermissionIfNeeded() {
        if (!hasHotspotPermissions()) {
            permissionLauncher.launch(neededHotspotPermissions())
        }
    }

    fun requestHotspotPermission() {
        if (!hasHotspotPermissions()) {
            permissionLauncher.launch(neededHotspotPermissions())
        }
    }

    class SynthNative(private val activity: AdminActivity) {
        @JavascriptInterface
        fun startVpn() {
            activity.runOnUiThread { activity.requestVpnStart() }
        }

        @JavascriptInterface
        fun stopVpn() {
            activity.runOnUiThread { activity.stopVpn() }
        }

        @JavascriptInterface
        fun isVpnActive(): Boolean = PortalVpnService.active

        @JavascriptInterface
        fun openWifiSettings() {
            activity.runOnUiThread { activity.openWifiSettings() }
        }

        @JavascriptInterface
        fun openHotspotSettings() {
            activity.runOnUiThread { activity.openHotspotSettings() }
        }

        @JavascriptInterface
        fun hotspotInfo(): String = activity.phoneHotspotInfo()

        @JavascriptInterface
        fun openInternetSettings() {
            activity.runOnUiThread { activity.openInternetSettings() }
        }

        @JavascriptInterface
        fun copyToClipboard(text: String): Boolean {
            return try {
                val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return false
                val done = CountDownLatch(1)
                val ok = AtomicInteger(0)
                activity.runOnUiThread {
                    try {
                        cm.setPrimaryClip(ClipData.newPlainText("SYNTHNET", text))
                        ok.set(1)
                    } catch (_: Exception) {
                        ok.set(0)
                    } finally {
                        done.countDown()
                    }
                }
                done.await(2, TimeUnit.SECONDS) && ok.get() == 1
            } catch (_: Exception) { false }
        }

        @JavascriptInterface
        fun isWifiEnabled(): Boolean = activity.isWifiEnabled()

        @JavascriptInterface
        fun wifiIpAddress(): String = activity.wifiIpAddress()

        @JavascriptInterface
        fun portalIpAddress(): String = activity.portalIpAddress()

        @JavascriptInterface
        fun hasHotspotPermission(): Boolean = activity.hasHotspotPermissions()

        @JavascriptInterface
        fun requestHotspotPermission() {
            activity.runOnUiThread { activity.requestHotspotPermission() }
        }

        @JavascriptInterface
        fun phoneNotificationState(): String = activity.phoneNotificationState()

        @JavascriptInterface
        fun requestPhoneNotifications() {
            activity.runOnUiThread { activity.requestPhoneNotifications() }
        }

        @JavascriptInterface
        fun openPhoneNotificationSettings() {
            activity.runOnUiThread { activity.openPhoneNotificationSettings() }
        }

        @JavascriptInterface
        fun sendTestNotification() {
            activity.runOnUiThread { activity.sendTestNotification() }
        }

        @JavascriptInterface
        fun appVersion(): String = activity.appVersion()

        @JavascriptInterface
        fun checkAppUpdate() { activity.checkAppUpdate() }

        @JavascriptInterface
        fun downloadUpdate(url: String) { activity.downloadUpdate(url) }

        @JavascriptInterface
        fun installUpdate() { activity.installUpdate() }

        @JavascriptInterface
        fun canInstallPackages(): Boolean = activity.canInstallPackages()

        @JavascriptInterface
        fun requestInstallPermission() {
            activity.runOnUiThread { activity.requestInstallPermission() }
        }

        @JavascriptInterface
        fun shareText(text: String, title: String): Boolean {
            return try {
                val intent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, text)
                    putExtra(Intent.EXTRA_SUBJECT, title)
                }
                val chooser = Intent.createChooser(intent, title)
                val done = CountDownLatch(1)
                val ok = AtomicInteger(0)
                activity.runOnUiThread {
                    try {
                        activity.startActivity(chooser)
                        ok.set(1)
                    } catch (_: Exception) {
                        ok.set(0)
                    } finally {
                        done.countDown()
                    }
                }
                done.await(2, TimeUnit.SECONDS) && ok.get() == 1
            } catch (_: Exception) { false }
        }

        @JavascriptInterface
        fun sendSms(phone: String, body: String): Boolean {
            return try {
                val intent = Intent(Intent.ACTION_SENDTO).apply {
                    data = Uri.parse("smsto:" + phone.trim())
                    putExtra("sms_body", body)
                }
                val done = CountDownLatch(1)
                val ok = AtomicInteger(0)
                activity.runOnUiThread {
                    try {
                        activity.startActivity(intent)
                        ok.set(1)
                    } catch (_: Exception) {
                        ok.set(0)
                    } finally {
                        done.countDown()
                    }
                }
                done.await(2, TimeUnit.SECONDS) && ok.get() == 1
            } catch (_: Exception) { false }
        }

        @JavascriptInterface
        fun openUrl(url: String): Boolean {
            return try {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                val done = CountDownLatch(1)
                val ok = AtomicInteger(0)
                activity.runOnUiThread {
                    try {
                        activity.startActivity(intent)
                        ok.set(1)
                    } catch (_: Exception) {
                        ok.set(0)
                    } finally {
                        done.countDown()
                    }
                }
                done.await(2, TimeUnit.SECONDS) && ok.get() == 1
            } catch (_: Exception) { false }
        }

        @JavascriptInterface
        fun isRooted(): Boolean {
            return try {
                val process = ProcessBuilder("su", "-c", "id").redirectErrorStream(true).start()
                val done = process.waitFor(5, TimeUnit.SECONDS)
                if (!done) { try { process.destroy() } catch (_: Exception) { }; false }
                else {
                    val out = try { process.inputStream.bufferedReader().readText() } catch (_: Exception) { "" }
                    process.exitValue() == 0 && out.contains("uid=0")
                }
            } catch (_: Exception) { false }
        }
    }
}
