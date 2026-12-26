package com.synthnetgo

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.synthnetgo.server.PortalServer
import com.synthnetgo.service.PortalVpnService
import com.synthnetgo.ui.theme.SynthNetGoTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL

class MainActivity : ComponentActivity() {
    private var vpnConsent = false
    private var pendingVoluntaryHotspot = false

    private val vpnPrepareLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == RESULT_OK) {
            PortalVpnService.start(this)
            vpnConsent = true
        }
    }

    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { grants ->
        val allGranted = grants.values.all { it }
        if (allGranted) {
            pendingVoluntaryHotspot = true
            startHotspotIfPending()
        }
    }

    private fun neededHotspotPermissions(): Array<String> {
        val list = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) list.add(Manifest.permission.NEARBY_WIFI_DEVICES)
        list.add(Manifest.permission.ACCESS_FINE_LOCATION)
        list.add(Manifest.permission.ACCESS_COARSE_LOCATION)
        return list.toTypedArray()
    }

    private fun hasHotspotPermissions(): Boolean =
        neededHotspotPermissions().all { ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED }

    private fun startHotspotIfPending() {
        if (!pendingVoluntaryHotspot) return
        pendingVoluntaryHotspot = false
        Thread {
            (application as SynthNetGoApp).server.hotspot.start()
        }.start()
    }

    fun requestHotspotStart() {
        if (hasHotspotPermissions()) {
            pendingVoluntaryHotspot = true
            startHotspotIfPending()
        } else {
            permissionLauncher.launch(neededHotspotPermissions())
        }
    }

    fun requestVpnStart() {
        val prepared: Intent? = VpnService.prepare(this)
        if (prepared != null) vpnPrepareLauncher.launch(prepared) else {
            PortalVpnService.start(this)
            vpnConsent = true
        }
    }

    fun stopVpn() {
        PortalVpnService.stop(this)
        vpnConsent = false
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as SynthNetGoApp
        try {
            startForegroundService(Intent(this, PortalService::class.java))
        } catch (_: Exception) {
            // The server still starts from Application.onCreate.
        }
        setContent {
            SynthNetGoTheme {
                Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    HomeScreen(app, this)
                }
            }
        }
        // Long-press app shortcut: open the admin screen directly.
        if (savedInstanceState == null) handleAdminIntent(intent)
    }

    companion object {
        const val ACTION_OPEN_ADMIN = "com.synthnetgo.action.OPEN_ADMIN"
    }

    fun stopHotspot() {
        Thread { (application as SynthNetGoApp).server.hotspot.stop() }.start()
    }

    fun openAdmin() {
        startActivity(Intent(this, AdminActivity::class.java))
    }

    private fun handleAdminIntent(intent: Intent?) {
        if (intent?.action == ACTION_OPEN_ADMIN) {
            intent.action = null
            openAdmin()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAdminIntent(intent)
    }

    fun openWifiSettings() {
        try {
            startActivity(Intent(Settings.ACTION_WIFI_SETTINGS))
        } catch (_: Exception) { }
    }
}

private fun fetchConfig(): String {
    val url = URL("http://127.0.0.1:${PortalServer.PORT}/api/config")
    val conn = url.openConnection() as HttpURLConnection
    return try {
        conn.connectTimeout = 3000
        conn.readTimeout = 3000
        conn.requestMethod = "GET"
        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val body = stream?.bufferedReader()?.use { it.readText() } ?: ""
        "HTTP $code (${body.length} bytes)\n${body.take(600)}"
    } catch (t: Throwable) {
        "Request failed: ${t.javaClass.simpleName}: ${t.message}"
    } finally {
        conn.disconnect()
    }
}

@Composable
fun HomeScreen(app: SynthNetGoApp, activity: MainActivity) {
    var serverText by remember { mutableStateOf("Starting server...") }
    var configText by remember { mutableStateOf("Checking /api/config ...") }
    var attempt by remember { mutableIntStateOf(0) }
    var hotspotText by remember { mutableStateOf("Hotspot: not started") }
    var vpnText by remember { mutableStateOf("Portal VPN: off") }
    var adminHint by remember { mutableStateOf("Admin: checking password setup...") }

    LaunchedEffect(attempt) {
        serverText = "Starting server..."
        configText = "Checking /api/config ..."
        val result = withContext(Dispatchers.IO) {
            val deadline = System.currentTimeMillis() + 8000
            while (System.currentTimeMillis() < deadline) {
                if (app.server.ready) break
                if (app.server.lastError != null) break
                Thread.sleep(200)
            }
            val serverState = if (app.server.ready) {
                "Server ready on port ${PortalServer.PORT}"
            } else {
                val err = app.server.lastError
                if (err != null) "Server failed:\n$err" else "Server did not start in 8 seconds"
            }
            val config = if (app.server.ready) fetchConfig() else "Not checked (server not ready)"
            serverState to config
        }
        serverText = result.first
        configText = result.second
        if (!app.server.ready && app.server.lastError == null) {
            serverText = "Server still starting... Tap Retry to start it again."
        }
    }

    LaunchedEffect(Unit) {
        while (true) {
            val hs = withContext(Dispatchers.IO) { app.server.hotspot.status() }
            val active = hs["active"]?.toString() == "true"
            hotspotText = if (active) {
                "Hotspot: on · SSID ${hs["ssid"]?.toString()?.trim('"') ?: "?"} · password ${hs["password"]?.toString()?.trim('"') ?: "?"}"
            } else {
                "Hotspot: off · ${hs["message"]?.toString()?.trim('"') ?: ""}"
            }
            adminHint = if (app.server.settings.hasAdminPassword) {
                "Admin: tap Open admin dashboard and enter your admin password. Change it later in Security. You stay signed in for 12 hours, even after a restart."
            } else {
                "Admin: tap Open admin dashboard to create your admin password. You stay signed in for 12 hours, even after a restart."
            }
            kotlinx.coroutines.delay(3000)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(text = "SynthNetGo", style = MaterialTheme.typography.headlineMedium)
        Spacer(modifier = Modifier.height(12.dp))
        SelectionContainer {
            Text(text = serverText, style = MaterialTheme.typography.bodyMedium)
        }
        Spacer(modifier = Modifier.height(16.dp))
        Text(text = "/api/config result", style = MaterialTheme.typography.titleSmall)
        Spacer(modifier = Modifier.height(4.dp))
        SelectionContainer {
            Text(
                text = configText,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.fillMaxWidth()
            )
        }
        Spacer(modifier = Modifier.height(16.dp))
        Button(onClick = {
            app.startServer()
            attempt += 1
        }) {
            Text(text = if (app.server.ready) "Check again" else "Retry")
        }

        Spacer(modifier = Modifier.height(16.dp))
        Text(text = "Admin dashboard", style = MaterialTheme.typography.titleSmall)
        Spacer(modifier = Modifier.height(4.dp))
        Button(onClick = { activity.openAdmin() }) { Text("Open admin dashboard") }
        Spacer(modifier = Modifier.height(6.dp))
        SelectionContainer {
            Text(
                text = adminHint,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.fillMaxWidth()
            )
        }

        Spacer(modifier = Modifier.height(16.dp))
        Text(text = hotspotText, style = MaterialTheme.typography.bodySmall, modifier = Modifier.fillMaxWidth())
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = {
                hotspotText = "Hotspot: starting..."
                activity.requestHotspotStart()
            }) { Text("Start hotspot") }
            OutlinedButton(onClick = {
                activity.stopHotspot()
                hotspotText = "Hotspot: stopping..."
            }) { Text("Stop") }
        }
        Spacer(modifier = Modifier.height(8.dp))
        OutlinedButton(onClick = { activity.openWifiSettings() }) { Text("Wi-Fi settings") }
        Text(
            text = "Tap Start hotspot here, or use Start in the admin hotspot card inside the app. The app stops the portal VPN first because many phones block the hotspot while a VPN is on.",
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.fillMaxWidth()
        )

        Spacer(modifier = Modifier.height(12.dp))
        Text(text = vpnText, style = MaterialTheme.typography.bodySmall, modifier = Modifier.fillMaxWidth())
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = {
                vpnText = "Portal VPN: asking permission..."
                activity.requestVpnStart()
                vpnText = if (PortalVpnService.active) "Portal VPN: on" else "Portal VPN: starting (allow the connection prompt)"
            }) { Text("Start portal VPN") }
            OutlinedButton(onClick = {
                activity.stopVpn()
                vpnText = "Portal VPN: off"
            }) { Text("Stop") }
        }
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = "Open http://127.0.0.1:${PortalServer.PORT}/login in Chrome to test the portal.",
            style = MaterialTheme.typography.bodySmall
        )
    }
}
