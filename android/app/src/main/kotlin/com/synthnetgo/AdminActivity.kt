package com.synthnetgo

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.synthnetgo.server.PortalServer
import com.synthnetgo.service.PortalVpnService

class AdminActivity : ComponentActivity() {
    private val vpnPrepareLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == RESULT_OK) {
            PortalVpnService.start(this)
        }
    }

    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val web = WebView(this)
        web.setBackgroundColor(Color.parseColor("#020617"))
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.loadWithOverviewMode = true
        web.settings.useWideViewPort = true
        web.addJavascriptInterface(SynthNative(this), "SynthNative")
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
        fun hasHotspotPermission(): Boolean = activity.hasHotspotPermissions()

        @JavascriptInterface
        fun requestHotspotPermission() {
            activity.runOnUiThread { activity.requestHotspotPermission() }
        }
    }
}
