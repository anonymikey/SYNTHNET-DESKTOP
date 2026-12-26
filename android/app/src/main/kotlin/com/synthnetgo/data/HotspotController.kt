package com.synthnetgo.data

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.synthnetgo.service.PortalVpnService
import com.synthnetgo.util.SettingsStore
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Hotspot control for SynthNetGo. Android has no public API to start a full internet-sharing
 * hotspot from a normal app, so this uses LocalOnlyHotspot (API 26+) which shares Wi-Fi between
 * nearby devices without internet.
 *
 * Some phones refuse to start the hotspot while the portal VPN is up, and Android only lets the
 * app start the hotspot while SynthNetGo is on screen. So start() stops the portal VPN first and
 * reports clear reasons when the hotspot still cannot start.
 */
class HotspotController(private val context: Context, private val settings: SettingsStore) {
    private var reservation: WifiManager.LocalOnlyHotspotReservation? = null
    @Volatile private var active = false
    @Volatile private var ssid: String? = null
    @Volatile private var password: String? = null
    @Volatile private var lastMessage: String = "Hotspot not started."

    fun defaults(): JsonObject = buildJsonObject {
        put("ssid", settings.hotspotSsid)
        put("password", settings.hotspotPassword)
    }

    fun status(): JsonObject = buildJsonObject {
        put("ok", true)
        put("supported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
        put("active", active)
        put("state", if (active) "on" else "off")
        put("clients", 0)
        put("ssid", ssid)
        put("password", password)
        put("message", lastMessage)
        put("defaults", defaults())
    }

    private fun error(message: String, needsWifi: Boolean = false): JsonObject {
        lastMessage = message
        return buildJsonObject {
            put("ok", false); put("active", active); put("state", if (active) "on" else "off")
            put("clients", 0); put("message", message); put("needsWifi", needsWifi)
            put("ssid", ssid); put("password", password); put("defaults", defaults())
        }
    }

    private fun stopInternal() {
        try { reservation?.close() } catch (_: Exception) { }
        reservation = null
        active = false
    }

    fun stop(): JsonObject {
        stopInternal()
        ssid = null; password = null
        lastMessage = "Hotspot stopped."
        return buildJsonObject {
            put("ok", true); put("active", false); put("state", "off"); put("clients", 0)
            put("message", lastMessage); put("defaults", defaults())
        }
    }

    private fun reasonText(reason: Int): String = when (reason) {
        WifiManager.LocalOnlyHotspotCallback.ERROR_NO_CHANNEL ->
            "Hotspot could not start: no free Wi-Fi channel. Turn Wi-Fi off and on, then try again."
        WifiManager.LocalOnlyHotspotCallback.ERROR_INCOMPATIBLE_MODE ->
            "Hotspot could not start: this phone is in a mode that blocks it. Turn off the phone's own hotspot or tethering, turn Wi-Fi on, keep SynthNetGo on screen, then try again. Some phones cannot run Wi-Fi and hotspot at the same time."
        WifiManager.LocalOnlyHotspotCallback.ERROR_TETHERING_DISALLOWED ->
            "Hotspot is blocked on this phone for this app. Check tethering restrictions in the phone settings."
        else ->
            "Hotspot could not start (code $reason). Turn Wi-Fi on, keep SynthNetGo on screen, then try again."
    }

    fun start(): JsonObject {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return error("Hotspot control needs Android 8 or newer.")
        if (active) return buildJsonObject {
            put("ok", true); put("active", true); put("state", "on"); put("clients", 0)
            put("ssid", ssid); put("password", password)
            put("message", lastMessage); put("defaults", defaults())
        }
        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            ?: return error("Wi-Fi service is not available on this phone.")

        // Many phones refuse to start the hotspot while a VPN is active. Stop our portal VPN first.
        val vpnWasOn = PortalVpnService.active
        if (vpnWasOn) {
            try { PortalVpnService.stop(context) } catch (_: Exception) { }
            val deadline = System.currentTimeMillis() + 2500
            while (PortalVpnService.active && System.currentTimeMillis() < deadline) {
                try { Thread.sleep(100) } catch (_: InterruptedException) { break }
            }
        }

        if (!wifi.isWifiEnabled) {
            return error("Wi-Fi is off. Android needs Wi-Fi switched on to start the hotspot. Tap \"Wi-Fi settings\", turn Wi-Fi on, then tap Start hotspot again.", needsWifi = true)
        }

        val latch = CountDownLatch(1)
        var result: JsonObject? = null
        Handler(Looper.getMainLooper()).post {
            try {
                wifi.startLocalOnlyHotspot(object : WifiManager.LocalOnlyHotspotCallback() {
                    override fun onStarted(res: WifiManager.LocalOnlyHotspotReservation) {
                        stopInternal()
                        reservation = res
                        val cfg = res.wifiConfiguration
                        ssid = cfg?.SSID?.trim('"') ?: "AndroidShare"
                        password = cfg?.preSharedKey ?: ""
                        active = true
                        val vpnNote = if (vpnWasOn) " The portal VPN was stopped so the hotspot could start. Start the portal VPN again if you need it." else ""
                        lastMessage = "Local-only hotspot started. This shares Wi-Fi without internet.$vpnNote"
                        result = buildJsonObject {
                            put("ok", true); put("active", true); put("state", "on"); put("clients", 0)
                            put("ssid", ssid); put("password", password)
                            put("vpnStopped", vpnWasOn)
                            put("message", lastMessage); put("defaults", defaults())
                        }
                        latch.countDown()
                    }

                    override fun onFailed(reason: Int) {
                        active = false
                        result = error(reasonText(reason))
                        latch.countDown()
                    }

                    override fun onStopped() {
                        active = false
                        reservation = null
                        lastMessage = "Hotspot stopped by the system."
                    }
                }, Handler(Looper.getMainLooper()))
            } catch (e: SecurityException) {
                result = error("Hotspot permission is missing. Allow location / nearby Wi-Fi permission, then try again.")
                latch.countDown()
            } catch (e: Exception) {
                result = error("Hotspot could not start: ${e.message ?: e.javaClass.simpleName}")
                latch.countDown()
            }
        }
        latch.await(20, TimeUnit.SECONDS)
        return result ?: error("Hotspot start timed out.")
    }
}
