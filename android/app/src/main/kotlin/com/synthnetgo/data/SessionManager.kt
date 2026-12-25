package com.synthnetgo.data

import java.util.concurrent.ConcurrentHashMap

class SessionManager {
    private val sessions = ConcurrentHashMap<String, Session>()
    private val listeners = mutableListOf<() -> Unit>()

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

    fun get(ip: String): Session? = sessions[normIp(ip)]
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