package com.synthnetgo.data

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.synthnetgo.service.PortalVpnService
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Hotspot control for SynthNetGo. Android has no public API to start a full internet-sharing
 * hotspot from a normal app, so this uses LocalOnlyHotspot (API 26+) which shares Wi-Fi between
 * nearby devices without internet. The gate proxy then gives paid clients internet.
 *
 * Some phones refuse to start the hotspot while the portal VPN is up, and Android only lets the
 * app start the hotspot while SynthNetGo is on screen. So start() stops the portal VPN first and
 * reports clear reasons when the hotspot still cannot start.
 */
class HotspotController(private val context: Context, private val onStopped: () -> Unit = {}) {
    private var reservation: WifiManager.LocalOnlyHotspotReservation? = null
    @Volatile private var active = false
    @Volatile private var ssid: String? = null
    @Volatile private var password: String? = null
    @Volatile private var lastMessage: String = "Hotspot not started."

    private fun snapshot(ok: Boolean, message: String): JsonObject = buildJsonObject {
        put("ok", ok)
        put("supported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
        put("active", active)
        put("state", if (active) "on" else "off")
        put("ssid", ssid)
        put("password", password)
        put("message", message)
    }

    fun status(): JsonObject = snapshot(true, lastMessage)

    private fun error(message: String): JsonObject {
        lastMessage = message
        return snapshot(false, message)
    }

    private fun stopInternal() {
        try { reservation?.close() } catch (_: Exception) { }
        reservation = null
        active = false
    }

    fun stop(): JsonObject {
        stopInternal()
        ssid = null
        password = null
        lastMessage = "Hotspot stopped."
        return snapshot(true, lastMessage)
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
        if (active) return snapshot(true, lastMessage)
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
            return error("Wi-Fi is off. The phone needs Wi-Fi switched on for its own hotspot. Turn on Wi-Fi, then tap Start paid hotspot again.")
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
                        lastMessage = "Paid hotspot started without direct internet. The gate controls who can browse.$vpnNote"
                        result = snapshot(true, lastMessage)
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
                        try { onStopped() } catch (_: Exception) { }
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
