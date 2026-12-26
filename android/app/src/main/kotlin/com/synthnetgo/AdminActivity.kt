package com.synthnetgo

import android.annotation.SuppressLint
import android.graphics.Color
import android.os.Bundle
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import com.synthnetgo.server.PortalServer

/**
 * Shows the SynthNetGo admin dashboard inside the app (WebView on the local server).
 * Keeping admin inside the app lets Android start the hotspot from the admin page, because
 * LocalOnlyHotspot needs the app to be in the foreground.
 */
class AdminActivity : ComponentActivity() {
    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val web = WebView(this)
        web.setBackgroundColor(Color.parseColor("#020617"))
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.loadWithOverviewMode = true
        web.settings.useWideViewPort = true
        web.webViewClient = WebViewClient()
        setContentView(web)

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
}
