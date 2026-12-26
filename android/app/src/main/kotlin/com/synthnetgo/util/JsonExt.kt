package com.synthnetgo.util

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

fun JsonObject.str(key: String): String? {
    val e = this[key] ?: return null
    if (e is JsonNull) return null
    if (e is JsonPrimitive) return e.content
    return null
}

fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.content?.toLongOrNull()
fun JsonObject.int(key: String): Int? = (this[key] as? JsonPrimitive)?.content?.toIntOrNull()
fun JsonObject.num(key: String): Double? = (this[key] as? JsonPrimitive)?.content?.toDoubleOrNull()
fun JsonObject.bool(key: String): Boolean? {
    val p = this[key] as? JsonPrimitive ?: return null
    if (p is JsonNull) return null
    return p.booleanOrNull
}
fun JsonObject.obj(key: String): JsonObject? = this[key] as? JsonObject
fun JsonObject.arr(key: String): JsonArray? = this[key] as? JsonArray

fun JsonObjectBuilder.putLong(key: String, v: Long?) {
    if (v == null) put(key, JsonNull) else put(key, JsonPrimitive(v))
}

fun JsonObjectBuilder.putInt(key: String, v: Int?) {
    if (v == null) put(key, JsonNull) else put(key, JsonPrimitive(v))
}

fun JsonObjectBuilder.putDouble(key: String, v: Double?) {
    if (v == null) put(key, JsonNull) else put(key, JsonPrimitive(v))
}

fun JsonObjectBuilder.putBool(key: String, v: Boolean?) {
    if (v == null) put(key, JsonNull) else put(key, JsonPrimitive(v))
}

fun JsonObjectBuilder.putNullable(key: String, v: String?) {
    if (v == null) put(key, JsonNull) else put(key, JsonPrimitive(v))
}

fun JsonObjectBuilder.putElem(key: String, v: JsonElement?) {
    put(key, v ?: JsonNull)
}
