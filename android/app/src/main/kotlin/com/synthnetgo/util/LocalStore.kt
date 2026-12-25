package com.synthnetgo.util

import android.content.Context
import kotlinx.serialization.json.Json
import java.io.File

object LocalStore {
    val json = Json { ignoreUnknownKeys = true; prettyPrint = true; encodeDefaults = true }

    fun dir(context: Context, name: String): File =
        File(context.filesDir, name).also { it.mkdirs() }

    fun file(context: Context, name: String): File =
        File(context.filesDir, name)

    fun readText(file: File): String? =
        if (file.exists()) file.readText() else null

    fun writeText(file: File, text: String) {
        file.parentFile?.mkdirs()
        file.writeText(text)
    }

    fun copyAssetTree(context: Context, assetPath: String, target: File) {
        val assets = context.assets
        val list = try { assets.list(assetPath) } catch (_: Exception) { null }
        if (list.isNullOrEmpty()) {
            // leaf file
            target.parentFile?.mkdirs()
            assets.open(assetPath).use { input ->
                target.outputStream().use { out -> input.copyTo(out) }
            }
        } else {
            target.mkdirs()
            for (name in list) {
                copyAssetTree(context, "$assetPath/$name", File(target, name))
            }
        }
    }
}