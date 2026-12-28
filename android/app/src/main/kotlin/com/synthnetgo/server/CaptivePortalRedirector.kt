package com.synthnetgo.server

import android.content.Context
import android.util.Log
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Optional root-only captive portal redirector.
 *
 * Stock Android does not let an app bind DNS/HTTP ports for hotspot clients. On a rooted phone
 * the app uses `su` to add three iptables rules on the hotspot interface:
 *   - UDP 53 -> the app's DNS helper (answers every name with the hotspot IP)
 *   - TCP 80 -> the app's portal server (so probe requests get a redirect to the login page)
 *   - TCP 53 and TCP 853 are dropped, so clients fall back to UDP DNS.
 *
 * Only probe and HTTP traffic is redirected. The paid internet path is still the gate proxy.
 * All rules live in our own SYNTHNETGO chain and are removed when the paid hotspot stops.
 */
class CaptivePortalRedirector(@Suppress("UNUSED_PARAMETER") context: Context) {
    data class Status(val running: Boolean, val root: Boolean, val message: String)

    @Volatile private var running = false
    @Volatile private var root = false
    @Volatile private var rulesApplied = false
    @Volatile private var lastMessage = "Auto sign-in page is off. Start the paid hotspot to try root auto sign-in."

    @Volatile private var dnsRunning = false
    private var dnsSocket: DatagramSocket? = null
    private var dnsThread: Thread? = null
    private var dnsIp: ByteArray? = null

    fun status(): Status = Status(running, root, lastMessage)

    @Synchronized
    fun start(apIp: String, iface: String): Status {
        if (running) return status()
        if (!validIpv4(apIp) || !validIface(iface)) {
            lastMessage = "Auto sign-in page is off. The app could not find the hotspot network."
            return status()
        }
        stopDns()
        root = checkRoot()
        if (!root) {
            rulesApplied = false
            lastMessage = "Auto sign-in page is off. Root access was not granted. Root the phone with Magisk or KernelSU, allow root for SynthNetGo, then restart the paid hotspot. Without root, clients use the portal link or QR code."
            return status()
        }
        if (!startDns(apIp)) {
            rulesApplied = false
            lastMessage = "Auto sign-in page is off. The DNS helper could not start on $apIp."
            return status()
        }
        val res = runSu(applyScript(apIp, iface), 15_000)
        if (res.code != 0 || !res.out.contains("SYNTHNETGO_OK")) {
            stopDns()
            rulesApplied = false
            val why = res.out.lineSequence()
                .map { it.trim() }
                .firstOrNull { it.isNotEmpty() && it != "SYNTHNETGO_OK" }
                ?: "exit ${res.code}"
            lastMessage = "Auto sign-in page is off. Root could not add the redirect rules ($why)."
            Log.w(TAG, "Captive redirect apply failed: code=${res.code} out=${res.out}")
            return status()
        }
        rulesApplied = true
        running = true
        lastMessage = "Auto sign-in page is ON with root. Clients that join the paid hotspot get the portal sign-in page by themselves. They must keep mobile data off."
        Log.i(TAG, "Captive redirect is on for $apIp ($iface)")
        return status()
    }

    @Synchronized
    fun stop() {
        stopDns()
        running = false
        rulesApplied = false
        // Always try to remove stale rules, even if this process did not apply them
        // (for example after a crash or a restart).
        runSu(CLEANUP_SCRIPT, 8_000)
        lastMessage = "Auto sign-in page is off."
    }

    @Synchronized
    fun cleanup() {
        // Remove any rules left by an earlier run of SynthNetGo. The app cannot unroot
        // the phone; it only removes the iptables rules that auto sign-in added.
        stopDns()
        running = false
        rulesApplied = false
        runSu(CLEANUP_SCRIPT, 8_000)
        lastMessage = "Auto sign-in page is off."
    }

    // ---------- Root shell ----------

    private data class ShellResult(val code: Int, val out: String)

    private fun checkRoot(): Boolean {
        val res = runSu("id", 20_000)
        val ok = res.code == 0 && res.out.contains("uid=0")
        if (!ok) Log.i(TAG, "Root check failed: code=${res.code} out=${res.out}")
        return ok
    }

    private fun runSu(script: String, timeoutMs: Long): ShellResult {
        return try {
            val process = ProcessBuilder("su", "-c", script).redirectErrorStream(true).start()
            try { process.outputStream.close() } catch (_: Exception) { }
            val text = AtomicReference("")
            val reader = Thread({
                try {
                    text.set(process.inputStream.bufferedReader().use { it.readText().take(8192) })
                } catch (_: Exception) { }
            }, "synth-su-reader").apply { isDaemon = true; start() }
            val done = process.waitFor(timeoutMs, TimeUnit.MILLISECONDS)
            if (!done) {
                try { process.destroy() } catch (_: Exception) { }
                reader.join(300)
                return ShellResult(-1, text.get() + "\nROOT_TIMEOUT")
            }
            reader.join(1000)
            ShellResult(process.exitValue(), text.get().trim())
        } catch (e: Exception) {
            ShellResult(-2, e.message ?: "ROOT_UNAVAILABLE")
        }
    }

    private fun applyScript(apIp: String, iface: String): String {
        val dnsDest = "$apIp:$DNS_PORT"
        val httpDest = "$apIp:${PortalServer.PORT}"
        return """
            IPT=""
            for c in iptables iptables-legacy iptables-nft /system/bin/iptables /system/bin/iptables-legacy /system/bin/iptables-nft; do
              if command -v "${'$'}c" >/dev/null 2>&1; then IPT="${'$'}c"; break; fi
            done
            if [ -z "${'$'}IPT" ]; then echo NO_IPTABLES; exit 20; fi
            cleanup() {
              while ${'$'}IPT -w -t nat -D PREROUTING -j SYNTHNETGO 2>/dev/null; do :; done
              ${'$'}IPT -w -t nat -F SYNTHNETGO 2>/dev/null
              ${'$'}IPT -w -t nat -X SYNTHNETGO 2>/dev/null
            }
            cleanup
            ${'$'}IPT -w -t nat -N SYNTHNETGO || { echo CHAIN_FAILED; exit 21; }
            ${'$'}IPT -w -t nat -A SYNTHNETGO -i $iface -p udp --dport 53 -j DNAT --to-destination $dnsDest || { cleanup; echo DNS_RULE_FAILED; exit 22; }
            ${'$'}IPT -w -t nat -A SYNTHNETGO -i $iface -p tcp --dport 80 -j DNAT --to-destination $httpDest || { cleanup; echo HTTP_RULE_FAILED; exit 23; }
            ${'$'}IPT -w -t nat -A SYNTHNETGO -i $iface -p tcp --dport 53 -j DROP || { cleanup; echo TCP_DNS_RULE_FAILED; exit 24; }
            ${'$'}IPT -w -t nat -A SYNTHNETGO -i $iface -p tcp --dport 853 -j DROP || { cleanup; echo DOT_RULE_FAILED; exit 25; }
            if ! ${'$'}IPT -w -t nat -I PREROUTING 1 -j SYNTHNETGO; then cleanup; echo JUMP_FAILED; exit 26; fi
            echo SYNTHNETGO_OK
        """.trimIndent()
    }

    // ---------- DNS helper ----------

    private fun startDns(apIp: String): Boolean {
        return try {
            val addr = InetAddress.getByName(apIp)
            val bytes = addr.address
            if (bytes.size != 4) return false
            val socket = DatagramSocket(null)
            socket.reuseAddress = true
            socket.bind(InetSocketAddress(addr, DNS_PORT))
            socket.soTimeout = 1000
            dnsIp = bytes
            dnsSocket = socket
            dnsRunning = true
            dnsThread = Thread({ dnsLoop(socket) }, "synth-captive-dns").apply { isDaemon = true; start() }
            true
        } catch (e: Exception) {
            Log.e(TAG, "Captive DNS start failed", e)
            stopDns()
            false
        }
    }

    private fun stopDns() {
        dnsRunning = false
        try { dnsSocket?.close() } catch (_: Exception) { }
        dnsSocket = null
        dnsThread?.interrupt()
        dnsThread = null
        dnsIp = null
    }

    private fun dnsLoop(socket: DatagramSocket) {
        while (dnsRunning) {
            val buf = ByteArray(1024)
            val packet = DatagramPacket(buf, buf.size)
            try {
                socket.receive(packet)
            } catch (_: SocketTimeoutException) {
                continue
            } catch (_: Exception) {
                if (!dnsRunning) break else continue
            }
            val ip = dnsIp ?: continue
            val reply = buildDnsReply(buf, packet.length, ip) ?: continue
            try {
                socket.send(DatagramPacket(reply, reply.size, packet.address, packet.port))
            } catch (_: Exception) { }
        }
    }

    // Every A query gets the hotspot IP. AAAA and other types get an empty answer.
    private fun buildDnsReply(query: ByteArray, len: Int, ip: ByteArray): ByteArray? {
        if (len < 12) return null
        val flags = u16(query, 2)
        if ((flags and 0x8000) != 0) return null
        if (u16(query, 4) < 1) return null
        var pos = 12
        while (true) {
            if (pos >= len) return null
            val labelLen = query[pos].toInt() and 0xFF
            if (labelLen == 0) { pos++; break }
            if ((labelLen and 0xC0) != 0) return null
            pos += 1 + labelLen
            if (pos > len) return null
        }
        if (pos + 4 > len) return null
        val qtype = u16(query, pos)
        val qclass = u16(query, pos + 2)
        if (qclass != 1 && qclass != 255) return null
        val questionEnd = pos + 4
        val answer = qtype == 1 || qtype == 255
        val out = ByteArray(questionEnd + if (answer) 16 else 0)
        query.copyInto(out, 0, 0, 2)
        val rd = flags and 0x0100
        val opcode = flags and 0x7800
        putU16(out, 2, 0x8580 or opcode or rd)
        putU16(out, 4, 1)
        putU16(out, 6, if (answer) 1 else 0)
        putU16(out, 8, 0)
        putU16(out, 10, 0)
        query.copyInto(out, 12, 12, questionEnd)
        if (answer) {
            var p = questionEnd
            out[p++] = 0xC0.toByte()
            out[p++] = 0x0C
            putU16(out, p, 1); p += 2
            putU16(out, p, 1); p += 2
            putU32(out, p, 30L); p += 4
            putU16(out, p, 4); p += 2
            ip.copyInto(out, p, 0, 4)
        }
        return out
    }

    private fun u16(b: ByteArray, off: Int): Int = ((b[off].toInt() and 0xFF) shl 8) or (b[off + 1].toInt() and 0xFF)

    private fun putU16(b: ByteArray, off: Int, v: Int) {
        b[off] = ((v shr 8) and 0xFF).toByte()
        b[off + 1] = (v and 0xFF).toByte()
    }

    private fun putU32(b: ByteArray, off: Int, v: Long) {
        b[off] = ((v shr 24) and 0xFF).toByte()
        b[off + 1] = ((v shr 16) and 0xFF).toByte()
        b[off + 2] = ((v shr 8) and 0xFF).toByte()
        b[off + 3] = (v and 0xFF).toByte()
    }

    private fun validIpv4(value: String): Boolean {
        val parts = value.split(".")
        if (parts.size != 4) return false
        return parts.all { p ->
            p.isNotEmpty() && p.length <= 3 && p.all { it.isDigit() } && (p.toIntOrNull() ?: 256) in 0..255
        }
    }

    private fun validIface(value: String): Boolean = IFACE_RE.matches(value)

    companion object {
        const val DNS_PORT = 15353
        private const val TAG = "SynthCaptive"
        private val IFACE_RE = Regex("^[A-Za-z0-9_.:-]{1,32}$")

        private val CLEANUP_SCRIPT = """
            IPT=""
            for c in iptables iptables-legacy iptables-nft /system/bin/iptables /system/bin/iptables-legacy /system/bin/iptables-nft; do
              if command -v "${'$'}c" >/dev/null 2>&1; then IPT="${'$'}c"; break; fi
            done
            if [ -z "${'$'}IPT" ]; then exit 0; fi
            while ${'$'}IPT -w -t nat -D PREROUTING -j SYNTHNETGO 2>/dev/null; do :; done
            ${'$'}IPT -w -t nat -F SYNTHNETGO 2>/dev/null
            ${'$'}IPT -w -t nat -X SYNTHNETGO 2>/dev/null
            exit 0
        """.trimIndent()
    }
}
