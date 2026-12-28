package com.synthnetgo.server

import android.content.Context
import android.net.wifi.WifiManager
import android.util.Log
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ThreadFactory
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * No-root internet gate for the SynthNetGo paid hotspot.
 *
 * The phone runs a LocalOnlyHotspot, so clients have no direct internet route. Clients that paid
 * have an active session for their hotspot IP. They set the Wi-Fi proxy to the hotspot address
 * and [PORT], and this gate forwards only their HTTP and HTTPS (CONNECT) traffic. Every other
 * client gets only the portal link. Open connections are closed within a second after a package
 * expires or is revoked.
 *
 * This is a forward proxy. It only works for clients that use the Wi-Fi proxy setting. Local and
 * private destinations are blocked so a client cannot reach the portal admin server through it.
 */
class GateProxy(private val context: Context, private val isAuthed: (String) -> Boolean) {
    data class Status(val running: Boolean, val host: String, val port: Int, val activeConnections: Int, val message: String, val interfaceName: String = "")

    private data class ApBinding(val ip: String, val iface: String)
    private data class ApCandidate(val score: Int, val ipRank: Int, val ip: String, val iface: String)

    private data class ProxyRequest(val method: String, val target: String, val version: String, val headers: MutableList<Pair<String, String>>)

    private inner class Connection(val clientIp: String) {
        @Volatile var client: Socket? = null
        @Volatile var upstream: Socket? = null
        @Volatile var established = false
        val createdAt = System.currentTimeMillis()
        private val closed = AtomicBoolean(false)

        fun close() {
            if (!closed.compareAndSet(false, true)) return
            try { client?.close() } catch (_: Exception) { }
            try { upstream?.close() } catch (_: Exception) { }
            connections.remove(this)
        }
    }

    private val connections = ConcurrentHashMap.newKeySet<Connection>()
    private val workerSeq = AtomicInteger(0)
    private val workerFactory = ThreadFactory { r ->
        Thread(r, "synth-gate-worker-${workerSeq.incrementAndGet()}").apply { isDaemon = true }
    }
    private var workers: ExecutorService? = null
    private var serverSocket: ServerSocket? = null
    private var acceptThread: Thread? = null
    private var watchdogThread: Thread? = null
    @Volatile private var running = false
    @Volatile private var host = ""
    @Volatile private var iface = ""
    @Volatile private var lastMessage = "Gate proxy is off."

    fun host(): String = if (running) host else ""

    fun interfaceName(): String = if (running) iface else ""

    fun status(): Status = Status(running, if (running) host else "", PORT, connections.size, lastMessage, if (running) iface else "")

    @Synchronized
    fun start(): Status {
        if (running) return status()
        stopInternal()
        val binding = findApBinding(4000)
        if (binding == null) {
            running = false
            host = ""
            iface = ""
            lastMessage = "The app could not find the hotspot address. Stop the hotspot, then start it again."
            return status()
        }
        val apIp = binding.ip
        return try {
            val ss = ServerSocket()
            ss.reuseAddress = true
            ss.bind(InetSocketAddress(apIp, PORT), 50)
            serverSocket = ss
            host = apIp
            iface = binding.iface
            running = true
            lastMessage = "Gate proxy is on."
            workers = Executors.newCachedThreadPool(workerFactory)
            acceptThread = Thread({ acceptLoop(ss) }, "synth-gate-accept").apply { isDaemon = true; start() }
            watchdogThread = Thread({ watchdogLoop() }, "synth-gate-watch").apply { isDaemon = true; start() }
            Log.i(TAG, "Gate proxy listening on $apIp:$PORT (${binding.iface})")
            status()
        } catch (e: Exception) {
            val why = "The gate proxy could not start on port $PORT: ${e.message ?: e.javaClass.simpleName}."
            Log.e(TAG, "Gate proxy failed to start", e)
            stopInternal()
            host = ""
            iface = ""
            lastMessage = why
            status()
        }
    }

    @Synchronized
    fun stop() {
        stopInternal()
    }

    private fun stopInternal() {
        running = false
        try { serverSocket?.close() } catch (_: Exception) { }
        serverSocket = null
        acceptThread?.interrupt()
        acceptThread = null
        watchdogThread?.interrupt()
        watchdogThread = null
        for (c in connections.toList()) c.close()
        connections.clear()
        try { workers?.shutdownNow() } catch (_: Exception) { }
        workers = null
        host = ""
        iface = ""
        lastMessage = "Gate proxy is off."
    }

    private fun acceptLoop(ss: ServerSocket) {
        while (running) {
            val client = try { ss.accept() } catch (_: Exception) { if (!running) break else continue }
            val conn = Connection(normalizeIp(client.inetAddress))
            conn.client = client
            connections.add(conn)
            try {
                workers?.execute { handleClient(conn) }
            } catch (_: Exception) {
                conn.close()
            }
        }
    }

    private fun watchdogLoop() {
        while (running) {
            try {
                val now = System.currentTimeMillis()
                for (c in connections.toList()) {
                    if (!isAuthed(c.clientIp) && (c.established || now - c.createdAt > 2000)) c.close()
                }
            } catch (_: Exception) { }
            try { Thread.sleep(500) } catch (_: InterruptedException) { break }
        }
    }

    private fun handleClient(conn: Connection) {
        val client = conn.client ?: return
        try {
            client.soTimeout = 20000
            val request = readRequest(client.getInputStream()) ?: run { conn.close(); return }
            if (request.method.equals("CONNECT", true)) {
                handleConnect(conn, client, request)
            } else {
                handleHttp(conn, client, request)
            }
        } catch (_: Exception) {
            conn.close()
        } finally {
            // Relay connections keep upstream set until both sides finish.
            if (conn.upstream == null) conn.close()
        }
    }

    // ---------- HTTP proxy ----------

    private fun handleHttp(conn: Connection, client: Socket, request: ProxyRequest) {
        if (!isAuthed(conn.clientIp)) {
            reject(conn, client, "302 Found", "Pay first at the SynthNetGo portal.", mapOf("Location" to portalUrl()))
            return
        }
        val target = parseHttpTarget(request)
        if (target == null) {
            reject(conn, client, "400 Bad Request", "Bad proxy request.")
            return
        }
        val upstream = openUpstream(conn, client, target.first, target.second) ?: return
        try {
            conn.upstream = upstream
            upstream.soTimeout = 0
            client.soTimeout = 0
            val out = upstream.getOutputStream()
            val path = target.third
            val builder = StringBuilder()
            builder.append(request.method).append(' ').append(path).append(' ').append(request.version).append("\r\n")
            var hasHost = false
            for ((name, value) in request.headers) {
                when (name.lowercase()) {
                    "proxy-connection", "proxy-authorization", "connection", "keep-alive" -> continue
                    "host" -> hasHost = true
                }
                builder.append(name).append(": ").append(value).append("\r\n")
            }
            if (!hasHost) builder.append("Host: ").append(target.first).append("\r\n")
            builder.append("Connection: close\r\n\r\n")
            out.write(builder.toString().toByteArray(Charsets.ISO_8859_1))
            out.flush()
            conn.established = true
            relay(conn, client, upstream)
        } catch (_: Exception) {
            reject(conn, client, "502 Bad Gateway", UNREACHABLE_BODY)
        }
    }

    private fun parseHttpTarget(request: ProxyRequest): Triple<String, Int, String>? {
        val raw = request.target
        if (raw.startsWith("/")) {
            val hostHeader = request.headers.firstOrNull { it.first.equals("host", true) }?.second ?: return null
            val authority = parseAuthority(hostHeader, 80) ?: return null
            return Triple(authority.first, authority.second, raw)
        }
        val uri = try { URI(raw) } catch (_: Exception) { return null }
        val scheme = (uri.scheme ?: "").lowercase()
        if (scheme != "http" && scheme != "https") return null
        val host = uri.host ?: return null
        val port = if (uri.port > 0) uri.port else if (scheme == "https") 443 else 80
        if (port !in 1..65535) return null
        val path = (uri.rawPath?.takeIf { it.isNotEmpty() } ?: "/") + (uri.rawQuery?.let { "?$it" } ?: "")
        return Triple(host, port, path)
    }

    // ---------- HTTPS / CONNECT tunnel ----------

    private fun handleConnect(conn: Connection, client: Socket, request: ProxyRequest) {
        if (!isAuthed(conn.clientIp)) {
            reject(conn, client, "403 Forbidden", "Pay first at the SynthNetGo portal: " + portalUrl())
            return
        }
        val authority = parseAuthority(request.target, 443)
        if (authority == null) {
            reject(conn, client, "400 Bad Request", "Bad proxy request.")
            return
        }
        val upstream = openUpstream(conn, client, authority.first, authority.second) ?: return
        try {
            conn.upstream = upstream
            upstream.soTimeout = 0
            client.soTimeout = 0
            val out = client.getOutputStream()
            out.write("HTTP/1.1 200 Connection Established\r\n\r\n".toByteArray(Charsets.ISO_8859_1))
            out.flush()
            conn.established = true
            relay(conn, client, upstream)
        } catch (_: Exception) {
            reject(conn, client, "502 Bad Gateway", UNREACHABLE_BODY)
        }
    }

    private fun openUpstream(conn: Connection, client: Socket, hostName: String, port: Int): Socket? {
        val addresses = resolvePublicAll(hostName)
        if (addresses.isEmpty()) {
            reject(conn, client, "403 Forbidden", BLOCKED_BODY)
            return null
        }
        val upstream = connectAny(addresses, port)
        if (upstream == null) reject(conn, client, "502 Bad Gateway", UNREACHABLE_BODY)
        return upstream
    }

    private fun reject(conn: Connection, client: Socket, status: String, body: String, headers: Map<String, String> = emptyMap()) {
        try { sendResponse(client, status, headers, body) } catch (_: Exception) { }
        conn.close()
    }

    // ---------- Relay ----------

    private fun relay(conn: Connection, client: Socket, upstream: Socket) {
        val pool = workers ?: run { conn.close(); return }
        try {
            pool.execute { pump(conn, client, upstream) }
            pool.execute { pump(conn, upstream, client) }
        } catch (_: Exception) {
            conn.close()
        }
    }

    private fun pump(conn: Connection, from: Socket, to: Socket) {
        try {
            val input = from.getInputStream()
            val output = to.getOutputStream()
            val buf = ByteArray(16384)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                output.write(buf, 0, n)
                output.flush()
            }
            try { to.shutdownOutput() } catch (_: Exception) { }
        } catch (_: Exception) {
        } finally {
            conn.close()
        }
    }

    // ---------- Request and reply helpers ----------

    private fun readRequest(input: InputStream): ProxyRequest? {
        val header = readHeader(input) ?: return null
        val lines = header.split("\r\n")
        if (lines.isEmpty()) return null
        val first = lines[0].split(" ")
        if (first.size < 3) return null
        val headers = mutableListOf<Pair<String, String>>()
        for (i in 1 until lines.size) {
            val line = lines[i]
            if (line.isEmpty()) break
            val at = line.indexOf(':')
            if (at <= 0) continue
            headers.add(line.substring(0, at).trim() to line.substring(at + 1).trim())
        }
        return ProxyRequest(first[0], first[1], first[2], headers)
    }

    private fun readHeader(input: InputStream): String? {
        val out = ByteArrayOutputStream()
        var state = 0
        while (out.size() < 32768) {
            val b = input.read()
            if (b < 0) return null
            out.write(b)
            when {
                state == 0 && b == '\r'.code -> state = 1
                state == 1 && b == '\n'.code -> state = 2
                state == 2 && b == '\r'.code -> state = 3
                state == 3 && b == '\n'.code -> return out.toString("ISO-8859-1")
                else -> state = 0
            }
        }
        return null
    }

    private fun sendResponse(client: Socket, status: String, headers: Map<String, String>, body: String?) {
        val bytes = (body ?: "").toByteArray(Charsets.UTF_8)
        val head = StringBuilder()
        head.append("HTTP/1.1 ").append(status).append("\r\n")
        head.append("Connection: close\r\n")
        for ((name, value) in headers) head.append(name).append(": ").append(value).append("\r\n")
        if (body != null) {
            head.append("Content-Type: text/plain; charset=utf-8\r\n")
            head.append("Content-Length: ").append(bytes.size).append("\r\n")
        }
        head.append("\r\n")
        val out = client.getOutputStream()
        out.write(head.toString().toByteArray(Charsets.ISO_8859_1))
        if (body != null) out.write(bytes)
        out.flush()
    }

    private fun portalUrl(): String = if (host.isNotBlank()) "http://$host:${PortalServer.PORT}/login" else "the SynthNetGo portal"

    private fun parseAuthority(authority: String, defaultPort: Int): Pair<String, Int>? {
        val value = authority.trim()
        if (value.isEmpty()) return null
        if (value.startsWith("[")) {
            val end = value.indexOf(']')
            if (end <= 1) return null
            val hostPart = value.substring(1, end)
            val rest = value.substring(end + 1)
            val port = if (rest.startsWith(":")) rest.substring(1).toIntOrNull() ?: return null else defaultPort
            if (port !in 1..65535) return null
            return hostPart to port
        }
        val colon = value.lastIndexOf(':')
        if (colon > 0 && colon == value.indexOf(':')) {
            val hostPart = value.substring(0, colon)
            val port = value.substring(colon + 1).toIntOrNull() ?: return null
            if (hostPart.isEmpty() || port !in 1..65535) return null
            return hostPart to port
        }
        return value to defaultPort
    }

    private fun resolvePublicAll(hostName: String): List<InetAddress> {
        return try {
            InetAddress.getAllByName(hostName).filter { isPublicAddress(it) }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun connectAny(addresses: List<InetAddress>, port: Int): Socket? {
        for (address in addresses) {
            val socket = Socket()
            try {
                socket.connect(InetSocketAddress(address, port), 8000)
                return socket
            } catch (_: Exception) {
                try { socket.close() } catch (_: Exception) { }
            }
        }
        return null
    }

    private fun isPublicAddress(address: InetAddress): Boolean {
        if (address.isAnyLocalAddress || address.isLoopbackAddress || address.isLinkLocalAddress ||
            address.isSiteLocalAddress || address.isMulticastAddress) return false
        val b = address.address
        if (address is Inet4Address) {
            if (b.size < 4) return false
            val a0 = b[0].toInt() and 0xFF
            val a1 = b[1].toInt() and 0xFF
            val a2 = b[2].toInt() and 0xFF
            if (a0 == 0 || a0 == 10 || a0 == 127 || a0 >= 224) return false
            if (a0 == 100 && a1 in 64..127) return false
            if (a0 == 169 && a1 == 254) return false
            if (a0 == 172 && a1 in 16..31) return false
            if (a0 == 192 && a1 == 168) return false
            if (a0 == 192 && a1 == 0 && (a2 == 0 || a2 == 2)) return false
            if (a0 == 198 && (a1 == 18 || a1 == 19)) return false
            if (a0 == 198 && a1 == 51 && a2 == 100) return false
            if (a0 == 203 && a1 == 0 && a2 == 113) return false
            return true
        }
        if (b.isNotEmpty()) {
            val first = b[0].toInt() and 0xFF
            if ((first and 0xFE) == 0xFC) return false // IPv6 unique local (fc00::/7)
            if (first == 0xFE && b.size > 1 && (b[1].toInt() and 0xC0) == 0x80) return false // fe80::/10
        }
        return true
    }

    private fun normalizeIp(address: InetAddress): String = (address.hostAddress ?: "").removePrefix("::ffff:")

    private fun findApBinding(waitMs: Long): ApBinding? {
        val deadline = System.currentTimeMillis() + waitMs
        while (true) {
            findApBindingNow()?.let { return it }
            if (System.currentTimeMillis() >= deadline) return null
            try { Thread.sleep(150) } catch (_: InterruptedException) { return null }
        }
    }

    // Hotspot interfaces only. Never bind to the phone's home Wi-Fi station address.
    private fun findApBindingNow(): ApBinding? {
        return try {
            val ap = mutableListOf<ApCandidate>()
            val fallback = mutableListOf<ApCandidate>()
            val stationConnected = wifiStationConnected()
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces != null && interfaces.hasMoreElements()) {
                val nif = interfaces.nextElement()
                if (!nif.isUp || nif.isLoopback) continue
                val ifaceName = nif.name
                val name = ifaceName.lowercase()
                if (name.startsWith("tun") || name.startsWith("ppp") || name.startsWith("dummy") ||
                    name.startsWith("p2p") || name.startsWith("sit") || name.startsWith("v4-") ||
                    name.contains("rmnet") || name.contains("ccmni") || name.contains("clat")) continue
                val isAp = name.contains("softap") || name.startsWith("ap") || name.contains("_ap") ||
                    name.startsWith("swlan") || (name.contains("wlan") && !name.endsWith("0"))
                val isWlan0 = name == "wlan0" || name == "bridge0"
                if (!isAp && !(isWlan0 && !stationConnected)) continue
                val score = when {
                    name.contains("softap") || name.startsWith("ap") || name.contains("_ap") || name.startsWith("swlan") -> 0
                    name.contains("wlan") -> 1
                    else -> 2
                }
                val addresses = nif.inetAddresses
                while (addresses.hasMoreElements()) {
                    val addr = addresses.nextElement()
                    if (addr is Inet4Address && addr.isSiteLocalAddress && !addr.isLoopbackAddress) {
                        val ip = addr.hostAddress ?: continue
                        val item = ApCandidate(score, if (ip.endsWith(".1")) 0 else 1, ip, ifaceName)
                        if (isAp) ap.add(item) else fallback.add(item)
                    }
                }
            }
            (ap + fallback).sortedWith(compareBy({ it.score }, { it.ipRank })).firstOrNull()?.let { ApBinding(it.ip, it.iface) }
        } catch (_: Exception) {
            null
        }
    }

    // True when the phone is connected to an upstream Wi-Fi network (not just its own hotspot).
    private fun wifiStationConnected(): Boolean = try {
        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val ip = wifi?.connectionInfo?.ipAddress ?: 0
        ip != 0
    } catch (_: Exception) {
        true // Be safe: if we cannot tell, do not fall back to wlan0.
    }

    companion object {
        const val PORT = 8081
        private const val TAG = "SynthGate"
        private const val BLOCKED_BODY = "Local and private network addresses are blocked through the gate proxy. Open the portal link directly instead."
        private const val UNREACHABLE_BODY = "The gate could not reach that website."
    }
}
