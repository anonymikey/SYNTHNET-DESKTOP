package com.synthnetgo.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.synthnetgo.util.LocalStore
import com.synthnetgo.util.str
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Encrypted local recovery backups. Port of electron/data-backups.js.
 * Snapshots hold AES-256-GCM encrypted copies of the app data files, a SHA-256 per file,
 * and an HMAC over the metadata. The snapshot key is wrapped by a key held in Android Keystore.
 */
class BackupService(private val context: Context) {
    companion object {
        const val FORMAT_VERSION = 1
        val SNAPSHOT_ID = Regex("^backup-\\d{14}-[a-f0-9]{8}$")
        private val MAGIC = "SNBK1".toByteArray(Charsets.US_ASCII)
        private const val KEY_ALIAS = "synthnetgo-backup-wrap"
        private const val RETAIN = 5
        private val EXCLUDED = setOf("backups", "web")
        private val STAMP = DateTimeFormatter.ofPattern("yyyyMMddHHmmss").withZone(ZoneOffset.UTC)
    }

    private val dataDir: File = context.filesDir
    private val backupDir: File = File(dataDir, "backups")
    private val random = SecureRandom()

    private fun wrapKey(key: ByteArray): String {
        val wrap = keyStoreKey()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, wrap)
        val iv = cipher.iv
        val ct = cipher.doFinal(key)
        val enc = Base64.getEncoder()
        return enc.encodeToString(iv) + "." + enc.encodeToString(ct)
    }

    private fun unwrapKey(wrapped: String): ByteArray {
        val parts = wrapped.split(".")
        if (parts.size != 2) throw IllegalStateException("backup_metadata_invalid")
        val dec = Base64.getDecoder()
        val iv = dec.decode(parts[0]); val ct = dec.decode(parts[1])
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, keyStoreKey(), GCMParameterSpec(128, iv))
        val key = cipher.doFinal(ct)
        if (key.size != 32) throw IllegalStateException("backup_metadata_invalid")
        return key
    }

    private fun keyStoreKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    private fun hmac(key: ByteArray, text: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
    }

    private fun sha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun encrypt(input: ByteArray, key: ByteArray): ByteArray {
        val iv = ByteArray(12); random.nextBytes(iv)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        val out = cipher.doFinal(input)
        val tag = out.copyOfRange(out.size - 16, out.size)
        val ct = out.copyOfRange(0, out.size - 16)
        return MAGIC + iv + tag + ct
    }

    private fun decrypt(input: ByteArray, key: ByteArray): ByteArray {
        val min = MAGIC.size + 12 + 16
        if (input.size < min || !input.copyOfRange(0, MAGIC.size).contentEquals(MAGIC)) throw IllegalStateException("backup_payload_invalid")
        val iv = input.copyOfRange(MAGIC.size, MAGIC.size + 12)
        val tag = input.copyOfRange(MAGIC.size + 12, MAGIC.size + 28)
        val ct = input.copyOfRange(min, input.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        return cipher.doFinal(ct + tag)
    }

    private fun safeRelative(value: String): List<String> {
        if (value.isBlank() || value.contains('\u0000') || value.startsWith("/") || Regex("^[A-Za-z]:").matches(value))
            throw IllegalStateException("backup_invalid_path")
        val parts = value.replace('\\', '/').split('/')
        if (parts.any { it.isEmpty() || it == "." || it == ".." }) throw IllegalStateException("backup_invalid_path")
        return parts
    }

    private fun resolvedInside(root: File, relative: String): File {
        val target = File(root, safeRelative(relative).joinToString(File.separator))
        val rootPath = root.canonicalFile.toPath()
        if (!target.canonicalFile.toPath().startsWith(rootPath) || target.canonicalFile == root.canonicalFile)
            throw IllegalStateException("backup_invalid_path")
        return target
    }

    private fun walkDataFiles(root: File = dataDir): List<File> {
        val out = mutableListOf<File>()
        if (!root.exists()) return out
        fun visit(dir: File, top: Boolean) {
            val children = dir.listFiles()?.sortedBy { it.name } ?: return
            for (f in children) {
                if (top && (EXCLUDED.contains(f.name) || f.name.startsWith("."))) continue
                if (f.isDirectory) visit(f, false)
                else if (f.isFile) out.add(f)
                else throw IllegalStateException("backup_unsupported_file_type")
            }
        }
        visit(root, true)
        return out
    }

    private fun relative(root: File, file: File): String =
        file.relativeTo(root).invariantSeparatorsPath

    private fun encodeMetadata(m: JsonObject): String = LocalStore.json.encodeToString(JsonObject.serializer(), m)

    private fun metaMac(meta: JsonObject, key: ByteArray): String {
        val unsigned = JsonObject(meta.filterKeys { it != "metadataHmac" })
        return hmac(key, encodeMetadata(unsigned))
    }

    private fun readMetadata(dir: File): JsonObject {
        val f = File(dir, "metadata.json")
        if (!f.exists()) throw IllegalStateException("backup_metadata_invalid")
        val meta = LocalStore.json.parseToJsonElement(f.readText()) as? JsonObject ?: throw IllegalStateException("backup_metadata_invalid")
        if ((meta["formatVersion"] as? JsonPrimitive)?.content?.toIntOrNull() != FORMAT_VERSION) throw IllegalStateException("backup_metadata_invalid")
        val id = meta.str("snapshotId") ?: ""
        if (!SNAPSHOT_ID.matches(id)) throw IllegalStateException("backup_metadata_invalid")
        val files = meta["files"] as? JsonArray ?: throw IllegalStateException("backup_metadata_invalid")
        if (files.isEmpty() || meta.str("wrappedKey").isNullOrBlank()) throw IllegalStateException("backup_metadata_invalid")
        if (!Regex("^[a-f0-9]{64}$").matches(meta.str("metadataHmac") ?: "")) throw IllegalStateException("backup_metadata_invalid")
        val seen = mutableSetOf<String>()
        for (el in files) {
            val e = el as? JsonObject ?: throw IllegalStateException("backup_metadata_invalid")
            val path = e.str("path") ?: throw IllegalStateException("backup_metadata_invalid")
            safeRelative(path)
            if (!seen.add(path)) throw IllegalStateException("backup_metadata_invalid")
            if (!Regex("^payload/\\d{6}\\.bin$").matches(e.str("payload") ?: "")) throw IllegalStateException("backup_metadata_invalid")
            if ((e["size"] as? JsonPrimitive)?.content?.toLongOrNull() == null) throw IllegalStateException("backup_metadata_invalid")
            if (!Regex("^[a-f0-9]{64}$").matches(e.str("sha256") ?: "")) throw IllegalStateException("backup_metadata_invalid")
        }
        return meta
    }

    private fun verifySnapshot(dir: File): Pair<JsonObject, ByteArray> {
        val meta = readMetadata(dir)
        val key = unwrapKey(meta.str("wrappedKey") ?: "")
        val expected = metaMac(meta, key)
        if (!MessageDigest.isEqual(expected.toByteArray(), (meta.str("metadataHmac") ?: "").toByteArray()))
            throw IllegalStateException("backup_integrity_check_failed")
        var total = 0L
        val files = meta["files"] as JsonArray
        for (el in files) {
            val e = el as JsonObject
            val payload = resolvedInside(dir, e.str("payload") ?: "")
            val clear = decrypt(payload.readBytes(), key)
            if (clear.size.toLong() != ((e["size"] as? JsonPrimitive)?.content?.toLongOrNull() ?: -1) || sha256(clear) != e.str("sha256"))
                throw IllegalStateException("backup_integrity_check_failed")
            total += clear.size
        }
        val fileCount = (meta["fileCount"] as? JsonPrimitive)?.content?.toLongOrNull()
        val metaTotal = (meta["totalBytes"] as? JsonPrimitive)?.content?.toLongOrNull()
        if (fileCount != files.size.toLong() || metaTotal != total) throw IllegalStateException("backup_metadata_invalid")
        return Pair(meta, key)
    }

    private fun inspectSnapshot(id: String): JsonObject {
        return try {
            val dir = snapshotDir(id)
            val (meta, _) = verifySnapshot(dir)
            val out = LinkedHashMap<String, JsonElement>()
            out["ok"] = JsonPrimitive(true)
            meta.forEach { (k, v) -> out[k] = v }
            JsonObject(out)
        } catch (e: Exception) {
            buildJsonObject {
                put("snapshotId", id); put("ok", false)
                put("error", if (e.message == "backup_not_found") "backup_not_found" else "backup_invalid")
            }
        }
    }

    private fun snapshotDir(id: String): File {
        if (!SNAPSHOT_ID.matches(id)) throw IllegalStateException("backup_not_found")
        val d = File(backupDir, id)
        if (!d.exists()) throw IllegalStateException("backup_not_found")
        return d
    }

    fun list(): JsonArray {
        val dirs = backupDir.listFiles()?.filter { it.isDirectory && SNAPSHOT_ID.matches(it.name) } ?: emptyList()
        val results = dirs.map { inspectSnapshot(it.name) }
        return JsonArray(results.sortedByDescending { it.str("createdAt") ?: "" })
    }

    private fun prune(preserve: Set<String>) {
        val records = (backupDir.listFiles()?.filter { it.isDirectory && SNAPSHOT_ID.matches(it.name) } ?: emptyList()).mapNotNull { dir ->
            try {
                val (meta, _) = verifySnapshot(dir); Pair(dir, meta)
            } catch (_: Exception) { null }
        }.sortedByDescending { it.second.str("createdAt") ?: "" }
        var kept = 0
        for ((dir, meta) in records) {
            val id = meta.str("snapshotId") ?: dir.name
            if (preserve.contains(id) || kept < RETAIN) { kept++; continue }
            dir.deleteRecursively()
        }
    }

    fun createSnapshot(reason: String = "manual", fromVersion: String = "", toVersion: String = "", preserveSnapshotId: String = ""): JsonObject {
        return try {
            val files = walkDataFiles()
            if (files.isEmpty()) return buildJsonObject { put("ok", true); put("skipped", "empty") }
            backupDir.mkdirs()
            val now = System.currentTimeMillis()
            val stamp = STAMP.format(Instant.ofEpochMilli(now))
            val rand = ByteArray(4); random.nextBytes(rand)
            val snapshotId = "backup-$stamp-" + rand.joinToString("") { "%02x".format(it) }
            val stage = File(backupDir, ".$snapshotId.partial")
            val destination = File(backupDir, snapshotId)
            if (stage.exists()) stage.deleteRecursively()
            File(stage, "payload").mkdirs()
            val key = ByteArray(32); random.nextBytes(key)
            val entries = mutableListOf<JsonObject>()
            var total = 0L
            try {
                files.forEachIndexed { index, source ->
                    val clear = source.readBytes()
                    val payload = "payload/%06d.bin".format(index)
                    val enc = encrypt(clear, key)
                    resolvedInside(stage, payload).writeBytes(enc)
                    entries.add(buildJsonObject {
                        put("path", relative(dataDir, source)); put("payload", payload)
                        put("size", clear.size.toLong()); put("sha256", sha256(clear))
                    })
                    total += clear.size
                }
                val createdAt = Instant.ofEpochMilli(now).atOffset(ZoneOffset.UTC).format(DateTimeFormatter.ISO_INSTANT)
                val unsigned = buildJsonObject {
                    put("formatVersion", FORMAT_VERSION)
                    put("snapshotId", snapshotId)
                    put("createdAt", createdAt)
                    put("reason", reason)
                    put("fromVersion", fromVersion)
                    put("toVersion", toVersion)
                    put("fileCount", entries.size)
                    put("totalBytes", total)
                    put("wrappedKey", wrapKey(key))
                    put("files", JsonArray(entries))
                }
                val mac = metaMac(unsigned, key)
                val meta = JsonObject(LinkedHashMap<String, JsonElement>(unsigned).also { it["metadataHmac"] = JsonPrimitive(mac) })
                File(stage, "metadata.json").writeText(encodeMetadata(meta))
                verifySnapshot(stage)
                if (!stage.renameTo(destination)) throw IllegalStateException("backup_failed")
                prune(if (preserveSnapshotId.isNotBlank()) setOf(preserveSnapshotId) else emptySet())
                buildJsonObject {
                    put("ok", true); put("snapshotId", snapshotId); put("createdAt", createdAt)
                    put("fileCount", entries.size); put("totalBytes", total)
                }
            } catch (e: Exception) {
                stage.deleteRecursively()
                throw e
            }
        } catch (e: Exception) {
            buildJsonObject { put("ok", false); put("error", e.message ?: "backup_failed") }
        }
    }

    /** Restores a snapshot into the live data folder. Call reloadAll() after this succeeds. */
    fun restoreSnapshot(id: String): JsonObject {
        val snapshot = snapshotDir(id)
        val (meta, key) = verifySnapshot(snapshot)
        val stage = File(dataDir, ".data-restore-" + randomHex(6))
        stage.mkdirs()
        try {
            val files = meta["files"] as JsonArray
            for (el in files) {
                val e = el as JsonObject
                val rel = e.str("path") ?: throw IllegalStateException("backup_metadata_invalid")
                val dest = resolvedInside(stage, rel)
                dest.parentFile?.mkdirs()
                val clear = decrypt(resolvedInside(snapshot, e.str("payload") ?: "").readBytes(), key)
                dest.writeBytes(clear)
            }
            val staged = walkAll(stage)
            if (staged.size.toLong() != (meta["fileCount"] as? JsonPrimitive)?.content?.toLongOrNull()) throw IllegalStateException("backup_integrity_check_failed")
            for (f in staged) {
                val rel = relative(stage, f)
                val entry = files.map { it as JsonObject }.firstOrNull { it.str("path") == rel } ?: throw IllegalStateException("backup_integrity_check_failed")
                if (f.length() != ((entry["size"] as? JsonPrimitive)?.content?.toLongOrNull() ?: -1) || sha256(f.readBytes()) != entry.str("sha256"))
                    throw IllegalStateException("backup_integrity_check_failed")
            }
            val pre = createSnapshot("pre-restore", preserveSnapshotId = id)
            if (pre["ok"]?.toString() != "true") throw IllegalStateException("pre_restore_backup_failed:${pre.str("error")}")
            // Remove current data files (never backups/ or web/), then copy the staged files in.
            for (f in walkDataFiles()) { if (f.exists()) f.delete() }
            for (f in staged) {
                val rel = relative(stage, f)
                val dest = resolvedInside(dataDir, rel)
                dest.parentFile?.mkdirs()
                f.copyTo(dest, overwrite = true)
            }
            return buildJsonObject {
                put("ok", true)
                put("snapshotId", id)
                put("createdAt", meta.str("createdAt"))
                put("fileCount", (meta["fileCount"] as? JsonPrimitive)?.content?.toIntOrNull() ?: 0)
                put("preRestoreSnapshotId", pre.str("snapshotId"))
            }
        } finally {
            stage.deleteRecursively()
        }
    }

    private fun walkAll(root: File): List<File> {
        val out = mutableListOf<File>()
        fun visit(dir: File) {
            for (f in dir.listFiles() ?: emptyArray()) {
                if (f.isDirectory) visit(f) else if (f.isFile) out.add(f)
            }
        }
        visit(root)
        return out
    }

    private fun randomHex(n: Int): String {
        val b = ByteArray(n); random.nextBytes(b)
        return b.joinToString("") { "%02x".format(it) }
    }
}
