package com.synthnetgo.util

/** Kenyan mobile number normaliser shared by payments, reconnect and SMS. Returns 254XXXXXXXXX or null. */
object Phone {
    private val local = Regex("^0[17]\\d{8}$")
    private val intl = Regex("^\\+?254[17]\\d{8}$")
    private val bare = Regex("^[17]\\d{8}$")

    fun norm(input: String?): String? {
        val d = (input ?: "").replace(Regex("[\\s\\-()]"), "")
        return when {
            local.matches(d) -> "254" + d.substring(1)
            intl.matches(d) -> d.replace("+", "")
            bare.matches(d) -> "254$d"
            else -> null
        }
    }

    fun mask(p: String?): String {
        if (p == null) return ""
        return if (p.length >= 8) p.substring(0, 5) + "****" + p.substring(p.length - 3) else p
    }

    fun maskLocal(p: String): String =
        if (p.length >= 9) "0" + p.substring(3, 6) + " *** " + p.substring(p.length - 3) else p

    fun isIpv4(s: String?): Boolean =
        s != null && Regex("^\\d{1,3}(\\.\\d{1,3}){3}$").matches(s)

    fun normMac(input: String?): Boolean {
        val clean = (input ?: "").trim().uppercase()
        return Regex("^[0-9A-F]{2}([:-]?[0-9A-F]{2}){5}$").matches(clean)
    }

    fun mac(input: String?): String? {
        val clean = (input ?: "").uppercase().replace(Regex("[^0-9A-F]"), "")
        if (clean.length != 12) return null
        return clean.chunked(2).joinToString("-")
    }
}
