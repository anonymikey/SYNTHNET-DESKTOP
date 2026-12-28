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
import androidx.core.content.ContextCompat
import com.synthnetgo.server.PortalServer
import com.synthnetgo.service.PortalVpnService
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

    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { }

    private var webView: WebView? = null
    private var splashView: View? = null
    private var splashShownAt = 0L
    private var splashHidden = false
    private var adminPageReady = false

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

        requestHotspotPermissionIfNeeded()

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
        if (adminPageReady) sendHotspotRefresh()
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
            info.put("paid", paid)
            if (paidOn) {
                info.put("on", true)
                info.put("known", true)
                info.put("ssid", hsText("ssid"))
                info.put("password", hsText("password"))
                info.put("security", 1)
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
        try {
            val conn = java.net.URL("https://api.github.com/repos/anonymikey/SYNTHNET-DESKTOP/releases?per_page=30").openConnection() as java.net.HttpURLConnection
            conn.requestMethod = "GET"
            conn.connectTimeout = 10000
            conn.readTimeout = 15000
            conn.setRequestProperty("Accept", "application/vnd.github+json")
            conn.setRequestProperty("User-Agent", "SynthNetGo/$current")
            val code = conn.responseCode
            if (code in 200..299) {
                val text = conn.inputStream.bufferedReader().use { it.readText() }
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
                    if (t >= bestTime) { bestTime = t; best = r }
                }
                if (best != null) {
                    val tag = best.optString("tag_name", "")
                    val latestVer = tag.removePrefix("synthnetgo-v").removePrefix("v")
                    val assets = best.optJSONArray("assets")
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
                    val latestObj = org.json.JSONObject()
                    latestObj.put("version", latestVer)
                    latestObj.put("tag", tag)
                    latestObj.put("name", best.optString("name", tag))
                    latestObj.put("publishedAt", best.optString("published_at", ""))
                    latestObj.put("notes", best.optString("body", "").take(4000))
                    latestObj.put("downloadUrl", apkUrl)
                    latestObj.put("fileName", apkName)
                    latestObj.put("size", apkSize)
                    result.put("latest", latestObj)
                    result.put("updateAvailable", compareVersions(latestVer, current) > 0 && apkUrl.isNotEmpty())
                    result.put("releaseUrl", best.optString("html_url", ""))
                }
            }
            conn.disconnect()
        } catch (t: Throwable) {
            result.put("error", t.toString())
        }
        return result.toString()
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
    }
}
