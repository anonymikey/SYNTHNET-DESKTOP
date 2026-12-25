package com.synthnetgo.data

import android.content.Context
import com.synthnetgo.util.LocalStore
import kotlinx.serialization.builtins.ListSerializer

class VoucherRepository(private val context: Context) {
    private val file = LocalStore.file(context, "vouchers.json")
    private val vouchers: MutableList<Voucher> = mutableListOf()

    init {
        val text = LocalStore.readText(file)
        if (text != null) {
            try {
                vouchers.addAll(LocalStore.json.decodeFromString(ListSerializer(Voucher.serializer()), text))
            } catch (_: Exception) { }
        }
    }

    fun list(): List<Voucher> = vouchers.toList()

    fun add(code: String, minutes: Int): Voucher {
        val v = Voucher(code = code, minutes = minutes)
        vouchers.add(v)
        persist()
        return v
    }

    fun findByCode(code: String): Voucher? = vouchers.firstOrNull { it.code == code }

    fun redeem(code: String, phone: String): Voucher? {
        val idx = vouchers.indexOfFirst { it.code == code }
        if (idx < 0) return null
        val v = vouchers[idx].copy(usedBy = phone, expiresAt = System.currentTimeMillis() + vouchers[idx].minutes * 60_000L)
        vouchers[idx] = v
        persist()
        return v
    }

    fun remove(code: String): Boolean {
        val r = vouchers.removeAll { it.code == code }
        if (r) persist()
        return r
    }

    private fun persist() {
        LocalStore.writeText(file, LocalStore.json.encodeToString(ListSerializer(Voucher.serializer()), vouchers))
    }
}