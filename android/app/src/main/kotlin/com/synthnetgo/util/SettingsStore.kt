package com.synthnetgo.util

import android.content.Context
import java.security.SecureRandom

/**
 * App-private settings and provider credentials. Stored in SharedPreferences so they never
 * enter the repository or the portal data folder.
 */
class SettingsStore(context: Context) {
    private val prefs = context.getSharedPreferences("synthnetgo_settings", Context.MODE_PRIVATE)

    private fun randomHex(bytes: Int): String {
        val b = ByteArray(bytes)
        SecureRandom().nextBytes(b)
        return b.joinToString("") { "%02x".format(it) }
    }

    var adminToken: String
        get() {
            val cur = prefs.getString("adminToken", null)
            if (!cur.isNullOrBlank()) return cur
            val made = randomHex(16)
            prefs.edit().putString("adminToken", made).apply()
            return made
        }
        set(value) { prefs.edit().putString("adminToken", value).apply() }

    var courtneyKey: String
        get() = prefs.getString("courtneyKey", "") ?: ""
        set(value) { prefs.edit().putString("courtneyKey", value).apply() }

    var courtneySecret: String
        get() = prefs.getString("courtneySecret", "") ?: ""
        set(value) { prefs.edit().putString("courtneySecret", value).apply() }

    var courtneyAccount: String
        get() = prefs.getString("courtneyAccount", "") ?: ""
        set(value) { prefs.edit().putString("courtneyAccount", value).apply() }

    var courtneyBase: String
        get() = prefs.getString("courtneyBase", "https://courtneytech.xyz/api") ?: "https://courtneytech.xyz/api"
        set(value) { prefs.edit().putString("courtneyBase", value).apply() }

    var otsToken: String
        get() = prefs.getString("otsToken", "") ?: ""
        set(value) { prefs.edit().putString("otsToken", value).apply() }

    var otsSender: String
        get() = prefs.getString("otsSender", "") ?: ""
        set(value) { prefs.edit().putString("otsSender", value).apply() }

    var otsBase: String
        get() = prefs.getString("otsBase", "https://sms.ots.co.ke/api/v3") ?: "https://sms.ots.co.ke/api/v3"
        set(value) { prefs.edit().putString("otsBase", value).apply() }

    var hotspotSsid: String
        get() = prefs.getString("hotspotSsid", "SynthNetGo") ?: "SynthNetGo"
        set(value) { prefs.edit().putString("hotspotSsid", value).apply() }

    var hotspotPassword: String
        get() = prefs.getString("hotspotPassword", "synthnetgo") ?: "synthnetgo"
        set(value) { prefs.edit().putString("hotspotPassword", value).apply() }
}
