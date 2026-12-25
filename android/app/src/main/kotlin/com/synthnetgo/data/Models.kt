package com.synthnetgo.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

@Serializable
data class Brand(
    val name: String = "SYNTHNET",
    val tagline: String? = null,
    val logoUrl: String? = null
)

@Serializable
data class Payment(
    val method: String = "M-Pesa Till",
    val till: String = "",
    val accountName: String = "",
    val managedCourtney: Boolean = false,
    val supportPhone: String? = null,
    val instructions: List<String> = emptyList()
)

@Serializable
data class Tier(
    val id: String,
    val name: String,
    val priceKsh: Int,
    val minutes: Int,
    val note: String? = null,
    val dataCapGB: Int? = null
)

@Serializable
data class PortalConfig(
    val brand: Brand = Brand(),
    val payment: Payment = Payment(),
    val tiers: List<Tier> = emptyList(),
    val theme: JsonElement? = null,
    val greeting: JsonElement? = null,
    val reconnect: JsonElement? = null,
    val finance: JsonElement? = null,
    val sound: JsonElement? = null
)

@Serializable
data class Voucher(
    val code: String,
    val minutes: Int,
    val createdAt: Long = System.currentTimeMillis(),
    val expiresAt: Long? = null,
    val usedBy: String? = null
)

@Serializable
data class Session(
    val ip: String,
    val key: String,
    val code: String,
    val expiresAt: Long
)