package com.synthnetgo.service

import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.os.ParcelFileDescriptor
import com.synthnetgo.server.PortalServer
import java.io.FileInputStream
import java.net.InetAddress
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentHashMap

/**
 * Portal VPN layer for Android (no root).
 *
 * It creates a local TUN interface at 10.111.222.1 and answers:
 *   - UDP port 53 (DNS): every name resolves to 10.111.222.1
 *   - TCP port 80 (HTTP): every request gets a 302 redirect to the local portal
 *
 * That makes any browser on this phone open http://10.111.222.1:8080/login, which is the
 * SynthNetGo portal served by PortalServer. Hotspot clients do not route through the phone's
 * VPN on stock Android, so true gateway-level interception still depends on the phone vendor.
 */
class PortalVpnService : VpnService() {
    private var tun: ParcelFileDescriptor? = null
    private var tunOut: java.io.FileOutputStream? = null
    private var worker: Thread? = null
    @Volatile
    private var running = false

    private data class TcpState(val serverSeq: Long, val clientNext: Long, val sent: Boolean)

    private val tcpStates = ConcurrentHashMap<Int, TcpState>()
    private val portalIp = byteArrayOf(10, 111, 222.toByte(), 1)
    private val dnsIp = byteArrayOf(10, 111, 222.toByte(), 1)

    companion object {
        const val ACTION_START = "com.synthnetgo.vpn.START"
        const val ACTION_STOP = "com.synthnetgo.vpn.STOP"
        @Volatile var active = false
            private set

        fun start(context: Context) {
            val i = Intent(context, PortalVpnService::class.java).setAction(ACTION_START)
            context.startService(i)
        }

        fun stop(context: Context) {
            val i = Intent(context, PortalVpnService::class.java).setAction(ACTION_STOP)
            context.startService(i)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopVpn()
            stopSelf()
            return START_NOT_STICKY
        }
        startVpn()
        return START_STICKY
    }

    private fun startVpn() {
        if (running) return
        val builder = Builder()
            .setSession("SynthNetGo portal")
            .setMtu(1500)
            .addAddress("10.111.222.1", 24)
            .addRoute("0.0.0.0", 0)
            .addDnsServer("10.111.222.1")
        try { builder.addDisallowedApplication(packageName) } catch (_: Exception) { }
        val fd = try { builder.establish() } catch (_: Exception) { null } ?: return
        tun = fd
        tunOut = java.io.FileOutputStream(fd.fileDescriptor)
        running = true
        active = true
        worker = Thread({ loop(fd) }, "synthnetgo-vpn").apply { isDaemon = true; start() }
    }

    private fun stopVpn() {
        running = false
        active = false
        try { tunOut?.close() } catch (_: Exception) { }
        tunOut = null
        try { tun?.close() } catch (_: Exception) { }
        tun = null
        worker?.interrupt()
        worker = null
        tcpStates.clear()
    }

    override fun onDestroy() {
        stopVpn()
        super.onDestroy()
    }

    private fun loop(fd: ParcelFileDescriptor) {
        val input = FileInputStream(fd.fileDescriptor)
        val buf = ByteArray(32767)
        try {
            while (running) {
                val len = input.read(buf)
                if (len <= 0) continue
                try { handlePacket(buf, len) } catch (_: Exception) { }
            }
        } catch (_: Exception) {
        } finally {
            try { input.close() } catch (_: Exception) { }
        }
    }

    private fun writeTun(packet: ByteArray) {
        val out = tunOut ?: return
        try {
            synchronized(this) {
                out.write(packet)
                out.flush()
            }
        } catch (_: Exception) { }
    }

    private fun handlePacket(b: ByteArray, len: Int) {
        if (len < 20 || (b[0].toInt() and 0xF0) != 0x40) return
        val ihl = (b[0].toInt() and 0x0F) * 4
        if (ihl < 20 || len < ihl) return
        val proto = b[9].toInt() and 0xFF
        val totalLen = ((b[2].toInt() and 0xFF) shl 8) or (b[3].toInt() and 0xFF)
        if (totalLen < ihl || totalLen > len) return
        val srcIp = b.copyOfRange(12, 16)
        val dstIp = b.copyOfRange(16, 20)
        if (dstIp.contentEquals(portalIp)) return   // never answer our own packets

        when (proto) {
            17 -> handleUdp(b, ihl, totalLen, srcIp)
            6 -> handleTcp(b, ihl, totalLen, srcIp)
        }
    }

    // ---------- UDP / DNS ----------
    private fun handleUdp(b: ByteArray, ihl: Int, totalLen: Int, clientIp: ByteArray) {
        if (totalLen < ihl + 8) return
        val srcPort = u16(b, ihl)
        val dstPort = u16(b, ihl + 2)
        if (dstPort != 53) return
        val dnsLen = totalLen - ihl - 8
        if (dnsLen < 12) return
        val query = b.copyOfRange(ihl + 8, ihl + 8 + dnsLen)
        val reply = buildDnsReply(query) ?: return
        val udp = ByteArray(8 + reply.size)
        putU16(udp, 0, 53)
        putU16(udp, 2, srcPort)
        putU16(udp, 4, udp.size)
        putU16(udp, 6, 0)
        System.arraycopy(reply, 0, udp, 8, reply.size)
        val ip = ipHeader(17, dnsIp, clientIp, udp.size)
        writeTun(ip + udp)
    }

    private fun buildDnsReply(q: ByteArray): ByteArray? {
        if (q.size < 12) return null
        val qd = u16(q, 4)
        if (qd < 1) return null
        var pos = 12
        while (pos < q.size && q[pos].toInt() != 0) {
            val l = q[pos].toInt() and 0xFF
            if (l > 63) return null
            pos += 1 + l
        }
        if (pos + 5 > q.size) return null
        val questionEnd = pos + 5
        val out = ByteArray(questionEnd + 16)
        // Header: same id, standard response, recursion available, 1 answer.
        out[0] = q[0]; out[1] = q[1]
        out[2] = 0x81.toByte(); out[3] = 0x80.toByte()
        putU16(out, 4, 1)
        putU16(out, 6, 1)
        putU16(out, 8, 0)
        putU16(out, 10, 0)
        System.arraycopy(q, 12, out, 12, questionEnd - 12)
        var p = questionEnd
        out[p++] = 0xC0.toByte(); out[p++] = 0x0C
        putU16(out, p, 1); p += 2          // type A
        putU16(out, p, 1); p += 2          // class IN
        out[p++] = 0; out[p++] = 0; out[p++] = 0; out[p++] = 60
        putU16(out, p, 4); p += 2
        System.arraycopy(portalIp, 0, out, p, 4)
        return out
    }

    // ---------- TCP / HTTP captive portal redirect ----------
    private fun handleTcp(b: ByteArray, ihl: Int, totalLen: Int, clientIp: ByteArray) {
        if (totalLen < ihl + 20) return
        val tcpOff = ihl
        val srcPort = u16(b, tcpOff)
        val dstPort = u16(b, tcpOff + 2)
        if (dstPort != 80) return
        val seq = u32(b, tcpOff + 4)
        val dataOff = ((b[tcpOff + 12].toInt() shr 4) and 0x0F) * 4
        val flags = b[tcpOff + 13].toInt() and 0xFF
        val payloadLen = totalLen - ihl - dataOff
        val syn = (flags and 0x02) != 0
        val ack = (flags and 0x10) != 0
        val fin = (flags and 0x01) != 0
        val state = tcpStates[srcPort]

        if (syn && !ack) {
            val serverSeq = (System.nanoTime() and 0x7FFFFFFF)
            tcpStates[srcPort] = TcpState(serverSeq, (seq + 1) and 0xFFFFFFFFL, false)
            sendTcp(clientIp, srcPort, serverSeq, (seq + 1) and 0xFFFFFFFFL, 0x12, ByteArray(0)) // SYN-ACK
            return
        }
        if (fin) {
            if (state != null) {
                sendTcp(clientIp, srcPort, state.serverSeq + 1, (seq + 1) and 0xFFFFFFFFL, 0x11, ByteArray(0)) // FIN-ACK
                tcpStates.remove(srcPort)
            }
            return
        }
        if (payloadLen > 0 && state != null && !state.sent) {
            val host = portalHost()
            val body = "Redirecting to SynthNetGo portal..."
            val response = "HTTP/1.1 302 Found\r\n" +
                "Location: http://$host:${PortalServer.PORT}/login\r\n" +
                "Cache-Control: no-store\r\n" +
                "Connection: close\r\n" +
                "Content-Type: text/plain\r\n" +
                "Content-Length: ${body.toByteArray().size}\r\n\r\n" + body
            val bytes = response.toByteArray(Charsets.US_ASCII)
            val serverSeq = state.serverSeq + 1
            val clientNext = (seq + payloadLen) and 0xFFFFFFFFL
            sendTcp(clientIp, srcPort, serverSeq, clientNext, 0x18, bytes) // PSH-ACK
            val after = serverSeq + bytes.size
            sendTcp(clientIp, srcPort, after, clientNext, 0x11, ByteArray(0)) // FIN-ACK
            tcpStates[srcPort] = state.copy(serverSeq = after, clientNext = clientNext, sent = true)
        }
    }

    private fun portalHost(): String = try { InetAddress.getByAddress(portalIp).hostAddress ?: "10.111.222.1" } catch (_: Exception) { "10.111.222.1" }

    private fun sendTcp(clientIp: ByteArray, clientPort: Int, seq: Long, ack: Long, flags: Int, payload: ByteArray) {
        val tcpLen = 20 + payload.size
        val tcp = ByteArray(tcpLen)
        putU16(tcp, 0, 80)
        putU16(tcp, 2, clientPort)
        putU32(tcp, 4, seq)
        putU32(tcp, 8, ack)
        tcp[12] = 0x50
        tcp[13] = flags.toByte()
        putU16(tcp, 14, 65535)
        System.arraycopy(payload, 0, tcp, 20, payload.size)
        putU16(tcp, 16, tcpChecksum(portalIp, clientIp, tcp))
        val ip = ipHeader(6, portalIp, clientIp, tcpLen)
        writeTun(ip + tcp)
    }

    private fun ipHeader(proto: Int, src: ByteArray, dst: ByteArray, payloadLen: Int): ByteArray {
        val total = 20 + payloadLen
        val h = ByteArray(20)
        h[0] = 0x45
        putU16(h, 2, total)
        putU16(h, 6, 0x4000)
        h[8] = 64
        h[9] = proto.toByte()
        System.arraycopy(src, 0, h, 12, 4)
        System.arraycopy(dst, 0, h, 16, 4)
        putU16(h, 10, checksum(h, 0, 20))
        return h
    }

    private fun tcpChecksum(src: ByteArray, dst: ByteArray, tcp: ByteArray): Int {
        val pseudo = ByteArray(12 + tcp.size)
        System.arraycopy(src, 0, pseudo, 0, 4)
        System.arraycopy(dst, 0, pseudo, 4, 4)
        pseudo[9] = 6
        putU16(pseudo, 10, tcp.size)
        System.arraycopy(tcp, 0, pseudo, 12, tcp.size)
        return checksum(pseudo, 0, pseudo.size)
    }

    private fun checksum(data: ByteArray, offset: Int, length: Int): Int {
        var sum = 0L
        var i = offset
        val end = offset + length
        while (i + 1 < end) {
            sum += ((data[i].toInt() and 0xFF) shl 8) or (data[i + 1].toInt() and 0xFF)
            i += 2
        }
        if (i < end) sum += (data[i].toInt() and 0xFF) shl 8
        while ((sum shr 16) != 0L) sum = (sum and 0xFFFF) + (sum shr 16)
        return (sum.inv() and 0xFFFF).toInt()
    }

    private fun u16(b: ByteArray, off: Int): Int = ((b[off].toInt() and 0xFF) shl 8) or (b[off + 1].toInt() and 0xFF)
    private fun u32(b: ByteArray, off: Int): Long =
        ((b[off].toLong() and 0xFF) shl 24) or ((b[off + 1].toLong() and 0xFF) shl 16) or
            ((b[off + 2].toLong() and 0xFF) shl 8) or (b[off + 3].toLong() and 0xFF)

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
}
