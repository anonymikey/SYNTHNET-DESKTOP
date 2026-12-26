package com.synthnetgo.util

import kotlinx.serialization.json.JsonObject
import java.io.BufferedReader
import java.net.HttpURLConnection
import java.net.URL

/** Small blocking HTTP helper for provider calls (Courtney Tech, Olympus SMS). Never runs on the main thread. */
object Http {
    data class Result(val http: Int, val body: JsonObject?, val raw: String = "", val error: String? = null) {
        val reachable: Boolean get() = error == null
    }

    fun request(method: String, url: String, headers: Map<String, String> = emptyMap(), body: String? = null, timeoutMs: Int = 20000): Result {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(url).openConnection() as HttpURLConnection)
            conn.connectTimeout = timeoutMs
            conn.readTimeout = timeoutMs
            conn.requestMethod = method
            conn.useCaches = false
            conn.instanceFollowRedirects = false
            for ((k, v) in headers) conn.setRequestProperty(k, v)
            if (body != null) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val raw = stream?.bufferedReader()?.use(BufferedReader::readText) ?: ""
            val parsed = try {
                if (raw.isBlank()) null else LocalStore.json.parseToJsonElement(raw) as? JsonObject
            } catch (_: Exception) { null }
            Result(code, parsed, raw)
        } catch (t: Throwable) {
            Result(0, null, "", (t.javaClass.simpleName + ": " + (t.message ?: "")).take(200))
        } finally {
            try { conn?.disconnect() } catch (_: Exception) { }
        }
    }
}
