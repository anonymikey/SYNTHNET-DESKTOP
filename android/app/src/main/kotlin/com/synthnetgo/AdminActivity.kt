package com.synthnetgo

import android.Manifest
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.net.VpnService
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.synthnetgo.server.PortalServer
import com.synthnetgo.service.PortalVpnService
import org.json.JSONObject
import java.lang.reflect.Proxy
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
        web.webViewClient = WebViewClient()
        setContentView(web)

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

    private fun canWriteSettings(): Boolean = try { Settings.System.canWrite(this) } catch (_: Exception) { false }

    private fun sendHotspotResult(ok: Boolean, message: String) {
        val js = "window.__synthHotspotResult && window.__synthHotspotResult($ok, ${JSONObject.quote(message)})"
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

    private fun startPhoneHotspotNow() {
        if (PortalVpnService.active) PortalVpnService.stop(this)
        sendHotspotStatus("Starting phone hotspot…")
        Thread {
            val (ok, message) = tryStartTethering()
            // On failure, the JS callback opens the phone hotspot settings for the user.
            sendHotspotResult(ok, message)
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
                outcome.get() == 14 -> false to "This phone does not allow the app to start the hotspot. Turn it on in hotspot settings."
                else -> false to "The phone could not start the hotspot. Turn it on in hotspot settings."
            }
        } catch (_: SecurityException) {
            false to "This phone does not allow the app to start the hotspot. Turn it on in hotspot settings."
        } catch (_: Throwable) {
            false to "This phone does not allow the app to start the hotspot. Turn it on in hotspot settings."
        }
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

    // Phone hotspot name and password for the client poster. Many phones hide these; the operator can type them.
    private fun readSoftAp(): Pair<String, String> {
        return try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return "" to ""
            val wifi = getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return "" to ""
            val cfg = wifi.javaClass.getMethod("getSoftApConfiguration").invoke(wifi) ?: return "" to ""
            val ssid = try { cfg.javaClass.getMethod("getSsid").invoke(cfg) as? String ?: "" } catch (_: Throwable) { "" }
            val pass = try { cfg.javaClass.getMethod("getPassphrase").invoke(cfg) as? String ?: "" } catch (_: Throwable) { "" }
            ssid to pass
        } catch (_: Throwable) { "" to "" }
    }

    fun phoneHotspotName(): String = readSoftAp().first

    fun phoneHotspotPassword(): String = readSoftAp().second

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
    }
}
