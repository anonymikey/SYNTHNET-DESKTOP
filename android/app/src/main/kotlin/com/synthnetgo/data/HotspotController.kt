package com.synthnetgo.data

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.synthnetgo.util.SettingsStore
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Hotspot control for SynthNetGo. Android has no public API to start a full internet-sharing
 * hotspot from a normal app, so this uses LocalOnlyHotspot (API 26+) which shares Wi-Fi between
 * nearby devices without internet. The admin endpoint reports the real state and the system
 * SSID/password; nothing pretends that internet sharing is active.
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
        put("ssid", ssid)
        put("password", password)
        put("message", lastMessage)
        put("defaults", defaults())
    }

    private fun error(message: String): JsonObject {
        lastMessage = message
        return buildJsonObject {
            put("ok", false); put("active", active); put("message", message)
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
            put("ok", true); put("active", false); put("message", lastMessage); put("defaults", defaults())
        }
    }

    fun start(): JsonObject {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return error("Hotspot control needs Android 8 or newer.")
        if (active) return buildJsonObject {
            put("ok", true); put("active", true); put("ssid", ssid); put("password", password)
            put("message", lastMessage); put("defaults", defaults())
        }
        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            ?: return error("Wi-Fi service is not available on this phone.")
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
                        lastMessage = "Local-only hotspot started. This shares Wi-Fi without internet. To show the portal on this phone, start the portal VPN."
                        result = buildJsonObject {
                            put("ok", true); put("active", true); put("ssid", ssid); put("password", password)
                            put("message", lastMessage); put("defaults", defaults())
                        }
                        latch.countDown()
                    }

                    override fun onFailed(reason: Int) {
                        active = false
                        result = error("Hotspot could not start (code $reason). Check that Wi-Fi is on and location permission is allowed.")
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
