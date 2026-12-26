package com.synthnetgo.data

import java.util.concurrent.ConcurrentHashMap

class SessionManager {
    private val sessions = ConcurrentHashMap<String, Session>()
    private val revokedKeys = ConcurrentHashMap<String, Long>()
    private val listeners = mutableListOf<() -> Unit>()
    @Volatile
    private var outageStartedAt: Long? = null

    fun onChange(fn: () -> Unit) { listeners.add(fn) }
    private fun emit() { listeners.forEach { try { it() } catch (_: Exception) { } } }

    fun isAuthed(ip: String): Boolean {
        val k = normIp(ip)
        val s = sessions[k] ?: return false
        if (s.expiresAt <= System.currentTimeMillis()) {
            sessions.remove(k)
            emit()
            return false
        }
        return true
    }

    fun get(ip: String): Session? {
        val k = normIp(ip)
        val s = sessions[k] ?: return null
        if (s.expiresAt <= System.currentTimeMillis()) { sessions.remove(k); return null }
        return s
    }

    fun set(ip: String, data: Session) {
        sessions[normIp(ip)] = data
        emit()
    }

    fun remove(ip: String): Boolean {
        val r = sessions.remove(normIp(ip)) != null
        if (r) emit()
        return r
    }

    fun all(): List<Session> = sessions.values.toList()
    fun activeIps(): List<String> = sessions.keys.filter { isAuthed(it) }

    fun effectiveExpiresAt(ip: String): Long? = get(ip)?.expiresAt

    /** Removes the session and blocks that device key from silently reconnecting until cleared. */
    fun revoke(ip: String) {
        val s = sessions.remove(normIp(ip))
        if (s != null) revokedKeys[s.key] = System.currentTimeMillis()
        emit()
    }

    fun markRevoked(key: String) { revokedKeys[key] = System.currentTimeMillis() }
    fun clearRevoked(key: String) { revokedKeys.remove(key) }
    fun isRevoked(key: String): Boolean = revokedKeys.containsKey(key)

    fun pauseForOutage(startedAt: Long) { outageStartedAt = startedAt }
    fun outageStart(): Long? = outageStartedAt

    fun resumeAfterOutage(endedAt: Long, expiries: Map<String, Long>) {
        val started = outageStartedAt ?: return
        val credit = maxOf(0L, endedAt - started)
        outageStartedAt = null
        if (credit <= 0) return
        for ((ip, s) in sessions) {
            val base = expiries[s.code] ?: s.expiresAt
            sessions[ip] = s.copy(expiresAt = base)
        }
    }

    fun sweep() {
        var changed = false
        val now = System.currentTimeMillis()
        val it = sessions.iterator()
        while (it.hasNext()) {
            val e = it.next()
            if (e.value.expiresAt <= now) { it.remove(); changed = true }
        }
        if (changed) emit()
    }

    private fun normIp(ip: String): String = ip.removePrefix("::ffff:")

    companion object {
        fun startSweep(manager: SessionManager) {
            val thread = Thread {
                while (true) {
                    try { Thread.sleep(5000); manager.sweep() } catch (_: InterruptedException) { break } catch (_: Exception) { }
                }
            }
            thread.isDaemon = true
            thread.start()
        }
    }
}
