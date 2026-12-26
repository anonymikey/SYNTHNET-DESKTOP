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
    val badge: String? = null,
    val dataCapGB: Int? = null
)

@Serializable
data class VoucherDevice(
    val key: String,
    val type: String = "other",
    val boundAt: Long? = null,
    val viaMac: Boolean = false,
    val label: String? = null
)

/** One voucher record. [code] is null in the map-keyed store and filled by repositories. */
@Serializable
data class Voucher(
    val code: String? = null,
    val tier: String? = null,
    val minutes: Int = 60,
    val phone: String? = null,
    val device: String? = null,
    val devices: List<VoucherDevice> = emptyList(),
    val createdAt: Long = System.currentTimeMillis(),
    val redeemedAt: Long? = null,
    val expiresAt: Long? = null,
    val pausedMs: Long = 0,
    val lastOutageCreditMs: Long = 0,
    val lastOutageAt: Long? = null,
    val lastOutageId: String? = null,
    val disabled: Boolean = false,
    val awarded: Boolean = false,
    val note: String? = null,
    val managedTransactionId: String? = null
)

@Serializable
data class Session(
    val ip: String,
    val key: String,
    val code: String,
    val expiresAt: Long
)

@Serializable
data class PayRecord(
    val id: String,
    val ref: String,
    val tier: String,
    val minutes: Int,
    val amount: Int,
    val phone: String,
    val ip: String = "",
    val mac: String? = null,
    val key: String = "",
    val deviceType: String = "mobile",
    val status: String = "pending",
    val createdAt: Long,
    val lastQuery: Long = 0,
    val checkoutId: String? = null,
    val transactionId: String? = null,
    val message: String? = null,
    val voucher: String? = null,
    val receipt: String? = null,
    val paidAt: Long? = null
)

@Serializable
data class SmsEntry(
    val id: String,
    val kind: String,
    val to: List<String>,
    val text: String,
    val segments: Int = 1,
    val encoding: String = "GSM-7",
    val status: String = "queued",
    val attempts: Int = 0,
    val createdAt: Long,
    val nextAttemptAt: Long = createdAt,
    val sentAt: Long? = null,
    val providerRef: String? = null,
    val error: String? = null,
    val dedupeKey: String? = null,
    val validUntil: Long? = null,
    val scheduleTime: String? = null,
    val batch: String? = null,
    val noRetry: Boolean = false
)

data class RedeemResult(
    val ok: Boolean,
    val error: String? = null,
    val voucher: Voucher? = null,
    val code: String? = null
)
