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
import java.lang.reflect.Proxy
import java.io.File
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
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
    private var autoStartTried = false

    // Last tethering event from TetheringManager: 1 on, 2 off, -1 unknown.
    @Volatile private var tetherEventState = -1
    private var tetherEventCallback: Any? = null

    private val writeSettingsLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (canWriteSettings()) {
            startPhoneHotspotNow()
        } else {
            sendHotspotResult(false, "Permission was not allowed. Turn on the phone hotspot in hotspot settings.")
        }
    }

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

        registerTetheringEvents()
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

    override fun onDestroy() {
        try {
            val tm = getSystemService("tethering")
            val cb = tetherEventCallback
            if (tm != null && cb != null) {
                for (m in tm.javaClass.methods) {
                    if (m.name == "unregisterTetheringEventCallback" && m.parameterTypes.size == 1) {
                        try { m.invoke(tm, cb); break } catch (_: Throwable) { }
                    }
                }
            }
        } catch (_: Throwable) { }
        tetherEventCallback = null
        super.onDestroy()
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
        webView?.postDelayed({
            sendHotspotRefresh()
            autoStartHotspotOnOpen()
        }, 500)
    }

    private fun sendHotspotRefresh() {
        runOnUiThread {
            try { webView?.evaluateJavascript("window.__synthRefresh && window.__synthRefresh()", null) } catch (_: Exception) { }
        }
    }

    // Turn the phone hotspot on when the app opens, if this phone allows apps to start it.
    private fun autoStartHotspotOnOpen() {
        if (autoStartTried) return
        autoStartTried = true
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || Build.VERSION.SDK_INT >= 36) return
        if (readHotspotOn() == 1) return
        if (!canWriteSettings()) {
            sendHotspotStatus("Hotspot is off. Tap Start hotspot and allow 'Modify system settings', or turn the hotspot on in hotspot settings.")
            return
        }
        if (!hasHotspotPermissions()) {
            requestHotspotPermissionIfNeeded()
            return
        }
        startPhoneHotspotNow(auto = true)
    }

    private fun canWriteSettings(): Boolean = try { Settings.System.canWrite(this) } catch (_: Exception) { false }

    private fun sendHotspotResult(ok: Boolean, message: String, auto: Boolean = false) {
        val js = "window.__synthHotspotResult && window.__synthHotspotResult($ok, ${JSONObject.quote(message)}, $auto)"
        runOnUiThread {
            try { webView?.evaluateJavascript(js, null) } catch (_: Exception) { }
        }
    }

    private fun sendHotspotStatus(message: String) {
        val js = "window.__synthHotspotStatus && window.__synthHotspotStatus(${JSONObject.quote(message)})"
        runOnUiThread {
            try { webView?.evaluateJavascript(js, null) } catch (_: Exception) { }
        }
    }

    // Start the phone's real internet-sharing hotspot when the phone allows it.
    // Android 11-15 allows this for apps the user gave "Modify system settings" (WRITE_SETTINGS).
    // Android 16+ and most locked phones refuse; the app then opens hotspot settings instead.
    fun startPhoneHotspot() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || Build.VERSION.SDK_INT >= 36) {
            sendHotspotResult(false, "This Android version does not allow apps to start the hotspot. Turn it on in hotspot settings.")
            return
        }
        if (!canWriteSettings()) {
            try {
                writeSettingsLauncher.launch(Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, Uri.parse("package:$packageName")))
                sendHotspotStatus("Allow 'Modify system settings' for SynthNetGo. The app will start the hotspot when you come back.")
            } catch (_: Exception) {
                sendHotspotResult(false, "Allow Modify system settings for SynthNetGo, or turn on the hotspot in hotspot settings.")
            }
            return
        }
        startPhoneHotspotNow()
    }

    private fun startPhoneHotspotNow(auto: Boolean = false) {
        if (PortalVpnService.active) PortalVpnService.stop(this)
        sendHotspotStatus(if (auto) "Hotspot was off. Turning it on now…" else "Starting phone hotspot…")
        Thread {
            val (ok, message) = tryStartTethering()
            // On a manual failure, the JS callback opens the phone hotspot settings for the user.
            sendHotspotResult(ok, message, auto)
            sendHotspotRefresh()
        }.start()
    }

    fun stopPhoneHotspot() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || Build.VERSION.SDK_INT >= 36) {
            sendHotspotResult(false, "This Android version does not allow apps to stop the hotspot. Turn it off in hotspot settings.", true)
            return
        }
        sendHotspotStatus("Turning off phone hotspot…")
        Thread {
            val (ok, message) = tryStopTethering()
            sendHotspotResult(ok, message, true)
            sendHotspotRefresh()
        }.start()
    }

    private fun tryStartTethering(): Pair<Boolean, String> {
        return try {
            val tm = getSystemService("tethering")
                ?: return false to "This phone does not offer hotspot control. Turn it on in hotspot settings."
            val callbackClass = Class.forName("android.net.TetheringManager\$StartTetheringCallback")
            // Android 12+ uses TetheringRequest; Android 11 takes the type number directly.
            val requestClass = runCatching { Class.forName("android.net.TetheringManager\$TetheringRequest") }
                .getOrNull() ?: runCatching { Class.forName("android.net.TetheringRequest") }.getOrNull()
            val startMethod: java.lang.reflect.Method
            val requestArg: Any
            if (requestClass != null) {
                val builderClass = runCatching { Class.forName("android.net.TetheringManager\$TetheringRequest\$Builder") }
                    .getOrNull() ?: Class.forName("android.net.TetheringRequest\$Builder")
                val builder = builderClass.getConstructor(Int::class.javaPrimitiveType).newInstance(0)
                requestArg = builderClass.getMethod("build").invoke(builder)
                startMethod = tm.javaClass.getMethod("startTethering", requestClass, Executor::class.java, callbackClass)
            } else {
                requestArg = 0
                startMethod = tm.javaClass.getMethod("startTethering", Int::class.javaPrimitiveType, Executor::class.java, callbackClass)
            }
            val latch = CountDownLatch(1)
            val outcome = AtomicInteger(-1)
            val listener = Proxy.newProxyInstance(callbackClass.classLoader, arrayOf(callbackClass)) { proxy, method, args ->
                when (method.name) {
                    "onTetheringStarted" -> { outcome.set(0); latch.countDown(); null }
                    "onTetheringFailed" -> { outcome.set((args?.firstOrNull() as? Int) ?: 1); latch.countDown(); null }
                    "hashCode" -> System.identityHashCode(proxy)
                    "equals" -> proxy === args?.firstOrNull()
                    "toString" -> "SynthNetGoTetheringCallback"
                    else -> null
                }
            }
            startMethod.invoke(tm, requestArg, Executor { it.run() }, listener)
            val done = latch.await(15, TimeUnit.SECONDS)
            when {
                !done -> false to "The phone did not answer the hotspot request. Turn it on in hotspot settings."
                outcome.get() == 0 -> true to "Phone hotspot is on. Clients can join it now."
                outcome.get() == 18 -> true to "Phone hotspot is already on. Clients can join it now."
                readHotspotOn() == 1 -> true to "Phone hotspot is on. Clients can join it now."
                outcome.get() == 14 -> false to "This phone does not allow the app to start the hotspot. Turn it on in hotspot settings."
                else -> false to "The phone could not start the hotspot. Turn it on in hotspot settings."
            }
        } catch (_: SecurityException) {
            false to "This phone does not allow the app to start the hotspot. Turn it on in hotspot settings."
        } catch (_: Throwable) {
            false to "This phone does not allow the app to start the hotspot. Turn it on in hotspot settings."
        }
    }

    private fun tetheringRequest(requestClass: Class<*>): Any {
        val builderClass = runCatching { Class.forName("android.net.TetheringManager\$TetheringRequest\$Builder") }
            .getOrNull() ?: Class.forName("android.net.TetheringRequest\$Builder")
        val builder = builderClass.getConstructor(Int::class.javaPrimitiveType).newInstance(0)
        return builderClass.getMethod("build").invoke(builder)
    }

    // Turn off the phone hotspot. Uses hidden TetheringManager methods; the phone may refuse.
    private fun tryStopTethering(): Pair<Boolean, String> {
        return try {
            val tm = getSystemService("tethering")
                ?: return false to "This phone does not offer hotspot control. Turn it off in hotspot settings."
            val stopCallbackClass = runCatching { Class.forName("android.net.TetheringManager\$StopTetheringCallback") }.getOrNull()
            val requestClass = runCatching { Class.forName("android.net.TetheringManager\$TetheringRequest") }.getOrNull()
                ?: runCatching { Class.forName("android.net.TetheringRequest") }.getOrNull()
            val executor = Executor { it.run() }
            if (stopCallbackClass != null) {
                val latch = CountDownLatch(1)
                val outcome = AtomicInteger(-1)
                val listener = Proxy.newProxyInstance(stopCallbackClass.classLoader, arrayOf(stopCallbackClass)) { proxy, method, args ->
                    when (method.name) {
                        "onTetheringStopped" -> { outcome.set(0); latch.countDown(); null }
                        "onTetheringFailed" -> { outcome.set(1); latch.countDown(); null }
                        "hashCode" -> System.identityHashCode(proxy)
                        "equals" -> proxy === args?.firstOrNull()
                        "toString" -> "SynthNetGoStopCallback"
                        else -> null
                    }
                }
                for (m in tm.javaClass.methods) {
                    if (m.name != "stopTethering") continue
                    val types = m.parameterTypes
                    try {
                        when {
                            types.size == 3 && requestClass != null && types[0] == requestClass && types[1] == Executor::class.java ->
                                m.invoke(tm, tetheringRequest(requestClass), executor, listener)
                            types.size == 2 && types[0] == Executor::class.java ->
                                m.invoke(tm, executor, listener)
                            else -> continue
                        }
                        if (latch.await(10, TimeUnit.SECONDS)) {
                            return if (outcome.get() == 0) true to "Phone hotspot is off."
                            else false to "The phone could not turn off the hotspot. Turn it off in hotspot settings."
                        }
                    } catch (_: Throwable) { }
                }
            }
            // Older Android 11 hidden API: stopTethering(int) or stopTethering(int, String).
            for (m in tm.javaClass.methods) {
                if (m.name != "stopTethering") continue
                val types = m.parameterTypes
                try {
                    if (types.size == 1 && types[0] == Int::class.javaPrimitiveType) {
                        m.invoke(tm, 0)
                        return true to "Phone hotspot is off."
                    }
                    if (types.size == 2 && types[0] == Int::class.javaPrimitiveType && types[1] == String::class.java) {
                        m.invoke(tm, 0, packageName)
                        return true to "Phone hotspot is off."
                    }
                } catch (_: Throwable) { }
            }
            false to "This phone does not let the app turn off the hotspot. Turn it off in hotspot settings."
        } catch (_: Throwable) {
            false to "This phone does not let the app turn off the hotspot. Turn it off in hotspot settings."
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
        if (tetherEventState == 1) return 1
        if (tetherEventState == 2) return 0
        if (apInterfaceUp()) return 1
        return -1
    }

    // Listen for tethering changes so the dashboard status can update at once.
    private fun registerTetheringEvents() {
        try {
            val tm = getSystemService("tethering") ?: return
            val cbClass = Class.forName("android.net.TetheringManager\$TetheringEventCallback")
            val proxy = Proxy.newProxyInstance(cbClass.classLoader, arrayOf(cbClass)) { proxy, method, args ->
                when (method.name) {
                    "onTetheringStarted" -> { tetherEventState = 1; sendHotspotRefresh() }
                    "onTetheringStopped" -> { tetherEventState = 2; sendHotspotRefresh() }
                    "onTetheringFailed" -> { sendHotspotRefresh() }
                    "onTetheredInterfacesChanged" -> {
                        val set = args?.firstOrNull() as? Collection<*>
                        if (set != null) tetherEventState = if (set.isEmpty()) 2 else 1
                        sendHotspotRefresh()
                    }
                    "hashCode" -> System.identityHashCode(proxy)
                    "equals" -> proxy === args?.firstOrNull()
                    "toString" -> "SynthNetGoTetheringEvents"
                    else -> null
                }
            }
            tm.javaClass.getMethod("registerTetheringEventCallback", Executor::class.java, cbClass).invoke(tm, Executor { it.run() }, proxy)
            tetherEventCallback = proxy
        } catch (_: Throwable) { }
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

    // Can this phone use Wi-Fi and the hotspot at the same time: yes, no or unknown.
    private fun wifiSharingSupport(): String {
        return try {
            val wifi = getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return "unknown"
            val names = listOf("isStaApConcurrencySupported", "isStaBridgedApConcurrencySupported")
            var known = false
            var supported = false
            for (name in names) {
                try {
                    val r = wifi.javaClass.getMethod(name).invoke(wifi) as? Boolean
                    if (r != null) { known = true; if (r) supported = true }
                } catch (_: Throwable) { }
            }
            when { !known -> "unknown"; supported -> "yes"; else -> "no" }
        } catch (_: Throwable) { "unknown" }
    }

    // Best address for clients on this phone's hotspot: the hotspot interface first, then Wi-Fi.
    fun portalIpAddress(): String {
        val candidates = mutableListOf<Triple<Int, Int, String>>()
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces != null && interfaces.hasMoreElements()) {
                val nif = interfaces.nextElement()
                if (!nif.isUp || nif.isLoopback) continue
                val name = nif.name.lowercase()
                if (name.startsWith("tun") || name.startsWith("ppp") || name.startsWith("dummy") ||
                    name.startsWith("p2p") || name.startsWith("sit") || name.startsWith("v4-") ||
                    name.contains("rmnet") || name.contains("ccmni") || name.contains("clat")) continue
                val ifScore = when {
                    name.contains("softap") || name.startsWith("ap") || name.contains("_ap") -> 0
                    name.contains("swlan") -> 1
                    name.contains("wlan") && !name.endsWith("0") -> 2
                    name.contains("wlan") -> 3
                    name.contains("bridge") -> 4
                    else -> 5
                }
                val addresses = nif.inetAddresses
                while (addresses.hasMoreElements()) {
                    val addr = addresses.nextElement()
                    if (addr is Inet4Address && addr.isSiteLocalAddress && !addr.isLoopbackAddress) {
                        val ip = addr.hostAddress ?: continue
                        candidates.add(Triple(ifScore, if (ip.endsWith(".1")) 0 else 1, ip))
                    }
                }
            }
        } catch (_: Exception) { }
        if (candidates.isNotEmpty()) {
            candidates.sortWith(compareBy({ it.first }, { it.second }))
            return candidates.first().third
        }
        return wifiIpAddress()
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

    fun phoneHotspotName(): String = readSoftAp().first

    fun phoneHotspotPassword(): String = readSoftAp().second

    // One JSON snapshot for the dashboard: on/off, security, internet source and Wi-Fi sharing.
    fun phoneHotspotInfo(): String {
        val (ssid, pass, sec) = readSoftAp()
        val on = readHotspotOn()
        val info = JSONObject()
        info.put("on", if (on == -1) JSONObject.NULL else on == 1)
        info.put("known", on != -1)
        info.put("ssid", ssid)
        info.put("password", pass)
        info.put("security", sec)
        info.put("source", internetSource())
        info.put("wifiOn", isWifiEnabled())
        info.put("wifiSharing", wifiSharingSupport())
        info.put("canStart", Build.VERSION.SDK_INT in Build.VERSION_CODES.R until 36)
        info.put("writeSettings", canWriteSettings())
        info.put("permissions", hasHotspotPermissions())
        info.put("sdk", Build.VERSION.SDK_INT)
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
        fun startPhoneHotspot() {
            activity.runOnUiThread { activity.startPhoneHotspot() }
        }

        @JavascriptInterface
        fun stopPhoneHotspot() {
            activity.runOnUiThread { activity.stopPhoneHotspot() }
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
        fun hotspotSsid(): String = activity.phoneHotspotName()

        @JavascriptInterface
        fun hotspotPassword(): String = activity.phoneHotspotPassword()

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
        fun downloadUpdate(url: String) {
            activity.runOnUiThread { } // no-op; starts background below
            activity.downloadUpdate(url)
        }

        @JavascriptInterface
        fun installUpdate() {
            activity.runOnUiThread { activity.installUpdate() }
        }

        @JavascriptInterface
        fun canInstallPackages(): Boolean = activity.canInstallPackages()

        @JavascriptInterface
        fun requestInstallPermission() {
            activity.runOnUiThread { activity.requestInstallPermission() }
        }
    }
}
