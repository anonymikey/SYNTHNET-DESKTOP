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

    val hasAdminPassword: Boolean
        get() = !prefs.getString("adminPasswordHash", null).isNullOrBlank() &&
            !prefs.getString("adminPasswordSalt", null).isNullOrBlank()

    fun setAdminPassword(password: String) {
        val salt = ByteArray(16)
        SecureRandom().nextBytes(salt)
        val hash = pbkdf2(password, salt, 120_000, 256)
        prefs.edit()
            .putString("adminPasswordSalt", salt.joinToString("") { "%02x".format(it) })
            .putString("adminPasswordHash", hash.joinToString("") { "%02x".format(it) })
            .apply()
    }

    fun verifyAdminPassword(password: String): Boolean {
        if (!hasAdminPassword) return false
        val salt = unhex(prefs.getString("adminPasswordSalt", "") ?: "") ?: return false
        val expected = unhex(prefs.getString("adminPasswordHash", "") ?: "") ?: return false
        val actual = pbkdf2(password, salt, 120_000, 256)
        return java.security.MessageDigest.isEqual(actual, expected)
    }

    private fun pbkdf2(password: String, salt: ByteArray, iterations: Int, bits: Int): ByteArray {
        val spec = javax.crypto.spec.PBEKeySpec(password.toCharArray(), salt, iterations, bits)
        val skf = javax.crypto.SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
        return skf.generateSecret(spec).encoded
    }

    private fun unhex(hex: String): ByteArray? {
        if (hex.isEmpty() || hex.length % 2 != 0) return null
        return try {
            ByteArray(hex.length / 2) { i -> hex.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
        } catch (_: Exception) {
            null
        }
    }

    // Admin login sessions survive an app or server restart. Saved as "token:expiryMillis" lines.
    private fun loadAdminSessions(): MutableMap<String, Long> {
        val out = mutableMapOf<String, Long>()
        val raw = prefs.getString("adminSessions", "") ?: ""
        raw.lineSequence().forEach { line ->
            val i = line.lastIndexOf(':')
            if (i > 0) {
                val exp = line.substring(i + 1).toLongOrNull() ?: return@forEach
                if (exp > System.currentTimeMillis()) out[line.substring(0, i)] = exp
            }
        }
        return out
    }

    private fun saveAdminSessions(sessions: Map<String, Long>) {
        val raw = sessions.entries.joinToString("\n") { "${it.key}:${it.value}" }
        prefs.edit().putString("adminSessions", raw).apply()
    }

    @Synchronized
    fun adminSessionExpiry(token: String): Long? {
        if (token.isEmpty()) return null
        val sessions = loadAdminSessions()
        val exp = sessions[token] ?: return null
        if (exp <= System.currentTimeMillis()) {
            sessions.remove(token)
            saveAdminSessions(sessions)
            return null
        }
        return exp
    }

    @Synchronized
    fun saveAdminSession(token: String, expiry: Long) {
        val sessions = loadAdminSessions()
        sessions[token] = expiry
        saveAdminSessions(sessions)
    }

    @Synchronized
    fun removeAdminSession(token: String) {
        val sessions = loadAdminSessions()
        if (sessions.remove(token) != null) saveAdminSessions(sessions)
    }

    @Synchronized
    fun keepAdminSessions(keep: Set<String>) {
        val sessions = loadAdminSessions()
        sessions.keys.retainAll(keep)
        saveAdminSessions(sessions)
    }

    @Synchronized
    fun clearAdminSessions() {
        prefs.edit().remove("adminSessions").apply()
    }

    val hasAdminRecoveryCode: Boolean
        get() = !prefs.getString("adminRecoverySalt", null).isNullOrBlank() &&
            !prefs.getString("adminRecoveryHash", null).isNullOrBlank()

    fun setAdminRecoveryCode(code: String) {
        val salt = ByteArray(16)
        SecureRandom().nextBytes(salt)
        val hash = pbkdf2(code, salt, 120_000, 256)
        prefs.edit()
            .putString("adminRecoverySalt", salt.joinToString("") { "%02x".format(it) })
            .putString("adminRecoveryHash", hash.joinToString("") { "%02x".format(it) })
            .apply()
    }

    fun verifyAdminRecoveryCode(code: String): Boolean {
        if (!hasAdminRecoveryCode) return false
        val salt = unhex(prefs.getString("adminRecoverySalt", "") ?: "") ?: return false
        val expected = unhex(prefs.getString("adminRecoveryHash", "") ?: "") ?: return false
        val actual = pbkdf2(code, salt, 120_000, 256)
        return java.security.MessageDigest.isEqual(actual, expected)
    }

    fun clearAdminRecoveryCode() {
        prefs.edit().remove("adminRecoverySalt").remove("adminRecoveryHash").apply()
    }

    var hotspotSsid: String
        get() = prefs.getString("hotspotSsid", "SynthNetGo") ?: "SynthNetGo"
        set(value) { prefs.edit().putString("hotspotSsid", value).apply() }

    var hotspotPassword: String
        get() = prefs.getString("hotspotPassword", "synthnetgo") ?: "synthnetgo"
        set(value) { prefs.edit().putString("hotspotPassword", value).apply() }
}
