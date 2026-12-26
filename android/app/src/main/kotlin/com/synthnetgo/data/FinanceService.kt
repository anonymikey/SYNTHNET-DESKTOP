package com.synthnetgo.data

import com.synthnetgo.util.arr
import com.synthnetgo.util.long
import com.synthnetgo.util.num
import com.synthnetgo.util.obj
import com.synthnetgo.util.str
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.UUID

/** Cost settings behind the dashboard profit figures. Port of src/finance.js. */
class FinanceService(private val portal: PortalRepository) {
    data class Finance(
        val mpesaFeePct: Double,
        val smsUnitCostKsh: Double,
        val dailyCostKsh: Double,
        val expenses: List<Expense>
    )
    data class Expense(val id: String, val date: String, val label: String, val amountKsh: Double)

    private fun round2(x: Double): Double = Math.round(x * 100.0) / 100.0

    fun get(): Finance {
        val f = portal.raw().obj("finance") ?: JsonObject(emptyMap())
        val expenses = (f["expenses"] as? JsonArray)?.mapNotNull { el ->
            val e = el as? JsonObject ?: return@mapNotNull null
            val id = e.str("id") ?: return@mapNotNull null
            val date = e.str("date") ?: return@mapNotNull null
            val amount = e.num("amountKsh") ?: return@mapNotNull null
            if (!Regex("^\\d{4}-\\d{2}-\\d{2}$").matches(date) || amount <= 0) null
            else Expense(id, date, e.str("label") ?: "", amount)
        } ?: emptyList()
        return Finance(
            mpesaFeePct = f.num("mpesaFeePct") ?: 0.0,
            smsUnitCostKsh = f.num("smsUnitCostKsh") ?: 0.0,
            dailyCostKsh = f.num("dailyCostKsh") ?: 0.0,
            expenses = expenses
        )
    }

    fun toJson(f: Finance): JsonObject = buildJsonObject {
        put("mpesaFeePct", f.mpesaFeePct)
        put("smsUnitCostKsh", f.smsUnitCostKsh)
        put("dailyCostKsh", f.dailyCostKsh)
        put("expenses", JsonArray(f.expenses.map {
            buildJsonObject { put("id", it.id); put("date", it.date); put("label", it.label); put("amountKsh", it.amountKsh) }
        }))
    }

    private fun num(value: JsonElement?, label: String, min: Double, max: Double): Double? {
        if (value == null) return null
        val n = (value as? JsonPrimitive)?.content?.toDoubleOrNull() ?: throw IllegalArgumentException("$label must be a number from ${min.toInt()} to ${max.toInt()}.")
        if (!n.isFinite() || n < min || n > max) throw IllegalArgumentException("$label must be a number from ${min.toInt()} to ${max.toInt()}.")
        return round2(n)
    }

    private fun save(f: Finance): Finance {
        portal.patchPortal(buildJsonObject { put("finance", toJson(f)) })
        return get()
    }

    fun setRates(patch: JsonObject): Finance {
        var cur = get()
        num(patch["mpesaFeePct"], "M-Pesa fee (%)", 0.0, 100.0)?.let { cur = cur.copy(mpesaFeePct = it) }
        num(patch["smsUnitCostKsh"], "SMS cost per unit (KSh)", 0.0, 1000.0)?.let { cur = cur.copy(smsUnitCostKsh = it) }
        num(patch["dailyCostKsh"], "Daily running cost (KSh)", 0.0, 1_000_000.0)?.let { cur = cur.copy(dailyCostKsh = it) }
        return save(cur)
    }

    private fun validDate(date: String): Boolean =
        Regex("^\\d{4}-\\d{2}-\\d{2}$").matches(date) && try {
            val f = SimpleDateFormat("yyyy-MM-dd", Locale.US); f.isLenient = false; f.parse(date); true
        } catch (_: Exception) { false }

    fun addExpense(date: String?, label: String?, amount: JsonElement?): Finance {
        val cur = get()
        if (date == null || !validDate(date)) throw IllegalArgumentException("Pick a valid date for the expense.")
        val text = (label ?: "").replace(Regex("[\\u0000-\\u001f\\u007f]"), " ").trim().take(60)
        if (text.isEmpty()) throw IllegalArgumentException("Describe the expense (e.g. \"Router repair\").")
        if (cur.expenses.size >= 300) throw IllegalArgumentException("Too many expenses saved (max 300). Delete old ones first.")
        val amountVal = num(amount, "Expense amount (KSh)", 0.01, 100_000_000.0)
            ?: throw IllegalArgumentException("Expense amount (KSh) must be a number from 0 to 100000000.")
        val list = (cur.expenses + Expense(UUID.randomUUID().toString(), date, text, amountVal)).sortedByDescending { it.date }
        return save(cur.copy(expenses = list))
    }

    fun removeExpense(id: String): Finance {
        val cur = get()
        val next = cur.expenses.filter { it.id != id }
        if (next.size == cur.expenses.size) throw IllegalArgumentException("That expense was not found.")
        return save(cur.copy(expenses = next))
    }
}
