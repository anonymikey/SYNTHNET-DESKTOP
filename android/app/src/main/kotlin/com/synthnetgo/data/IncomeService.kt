package com.synthnetgo.data

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit

/** Business analytics: daily income, costs and growth in Nairobi days (EAT = UTC+3). Port of src/income.js. */
class IncomeService(
    private val portal: PortalRepository,
    private val vouchers: VoucherRepository,
    private val pay: PayService,
    private val sms: SmsService,
    private val finance: FinanceService
) {
    companion object {
        const val EAT = 10_800_000L
        const val DAY = 86_400_000L
        private val UTC = ZoneOffset.UTC
    }

    data class Event(val t: Long, val amount: Double, val phone: String?, val tier: String, val src: String)

    private fun round1(x: Double): Double = Math.round(x * 10.0) / 10.0
    private fun round2(x: Double): Double = Math.round(x * 100.0) / 100.0
    private fun pct(cur: Double, prev: Double): Double? =
        if (prev > 0) round1((cur - prev) / prev * 100.0) else if (cur > 0) null else 0.0

    private fun dayStart(ms: Long): Long = Math.floorDiv(ms + EAT, DAY) * DAY - EAT
    private fun dayKey(ms: Long): String = Instant.ofEpochMilli(ms + EAT).atOffset(UTC).toLocalDate().toString()
    private fun dowSunday(ms: Long): Int = Instant.ofEpochMilli(ms + EAT).atOffset(UTC).dayOfWeek.value % 7
    private fun weekStart(ms: Long): Long { val d = dayStart(ms); return d - ((dowSunday(d) + 6) % 7) * DAY }
    private fun monthStart(ms: Long): Long =
        Instant.ofEpochMilli(ms + EAT).atOffset(UTC).withDayOfMonth(1).truncatedTo(ChronoUnit.DAYS).toInstant().toEpochMilli() - EAT
    private fun prevMonthStart(ms: Long): Long =
        Instant.ofEpochMilli(ms + EAT).atOffset(UTC).withDayOfMonth(1).minusMonths(1).truncatedTo(ChronoUnit.DAYS).toInstant().toEpochMilli() - EAT
    private fun hourOf(ms: Long): Int = Instant.ofEpochMilli(ms + EAT).atOffset(UTC).hour
    private fun sum(list: List<Double>): Double = list.sum()

    private fun events(includeManual: Boolean): List<Event> {
        val tiers = portal.tiers().associateBy { it.id }
        val paid = pay.successes()
        val out = paid.map { r ->
            Event(t = r.paidAt ?: r.createdAt, amount = r.amount.toDouble(), phone = r.phone, tier = r.tier, src = "mpesa")
        }.toMutableList()
        if (includeManual) {
            val linked = paid.mapNotNull { it.voucher }.toSet()
            for (v in vouchers.salesCandidates()) {
                val code = v["code"]?.let { (it as? JsonPrimitive)?.content } ?: continue
                val tierId = v["tier"]?.let { (it as? JsonPrimitive)?.content }
                val tier = tiers[tierId] ?: continue
                if (linked.contains(code) || tier.priceKsh <= 0) continue
                val redeemedAt = v["redeemedAt"]?.let { (it as? JsonPrimitive)?.content?.toLongOrNull() } ?: continue
                out.add(Event(t = redeemedAt, amount = tier.priceKsh.toDouble(), phone = v["phone"]?.let { (it as? JsonPrimitive)?.content }, tier = tier.id, src = "manual"))
            }
        }
        return out.filter { it.t > 0 }.sortedBy { it.t }
    }

    private fun money(
        revenue: Double, fees: Double, smsCost: Double, fixed: Double, oneOff: Double
    ): Map<String, Double> {
        val cost = round2(fees + smsCost + fixed + oneOff)
        return linkedMapOf(
            "revenue" to round2(revenue), "fees" to round2(fees), "smsCost" to round2(smsCost),
            "fixed" to round2(fixed), "oneOff" to round2(oneOff), "cost" to cost, "profit" to round2(revenue - cost)
        )
    }

    private fun moneyJson(m: Map<String, Double>): JsonObject = buildJsonObject {
        for ((k, v) in m) put(k, v)
    }

    fun report(daysIn: Int = 30, includeManual: Boolean = false, date: String? = null, now: Long = System.currentTimeMillis()): JsonObject {
        val days = daysIn.coerceIn(7, 365)
        val evs = events(includeManual)
        val today = dayStart(now)
        val first = today - (days - 1) * DAY

        val fin = finance.get()
        val smsByDay = LinkedHashMap<String, Int>()
        for ((t, units) in sms.sentUnits()) {
            val k = dayKey(t)
            smsByDay[k] = (smsByDay[k] ?: 0) + units
        }
        val fixedFrom = evs.firstOrNull()?.let { dayStart(it.t) } ?: Long.MAX_VALUE

        fun inRange(from: Long, to: Long): List<Event> = evs.filter { it.t >= from && it.t < to }

        fun costsFor(from: Long, list: List<Event>): Map<String, Double> {
            val mpesa = sum(list.filter { it.src == "mpesa" }.map { it.amount })
            val revenue = sum(list.map { it.amount })
            val fees = round2(mpesa * fin.mpesaFeePct / 100.0)
            val smsCost = round2((smsByDay[dayKey(from)] ?: 0) * fin.smsUnitCostKsh)
            val share = if (from == today) Math.min(1.0, Math.max(0.0, (now - today).toDouble() / DAY)) else 1.0
            val fixed = if (from >= fixedFrom) round2(fin.dailyCostKsh * share) else 0.0
            val oneOff = round2(fin.expenses.filter { it.date == dayKey(from) }.sumOf { it.amountKsh })
            return money(revenue, fees, smsCost, fixed, oneOff)
        }

        fun financeOf(from: Long, to: Long): Map<String, Double> {
            var total = mapOf(
                "revenue" to 0.0, "fees" to 0.0, "smsCost" to 0.0, "fixed" to 0.0,
                "oneOff" to 0.0, "cost" to 0.0, "profit" to 0.0
            )
            var d = from
            while (d < to) {
                val list = inRange(d, d + DAY)
                val c = costsFor(d, list)
                val next = LinkedHashMap<String, Double>()
                for (k in total.keys) next[k] = round2((total[k] ?: 0.0) + (c[k] ?: 0.0))
                total = next
                d += DAY
            }
            return total
        }

        data class Day(
            val date: String, val income: Double, val sales: Int, val fees: Double, val smsCost: Double,
            val fixed: Double, val oneOff: Double, val cost: Double, val profit: Double, val mpesa: Double,
            val manual: Double, val customers: Int, val partial: Boolean, val ma7: Double?
        )

        val series = mutableListOf<Day>()
        for (i in -6 until days) {
            val from = first + i * DAY
            val list = inRange(from, from + DAY)
            val c = costsFor(from, list)
            val income = sum(list.map { it.amount })
            series.add(Day(
                date = dayKey(from), income = income, sales = list.size,
                fees = c["fees"] ?: 0.0, smsCost = c["smsCost"] ?: 0.0, fixed = c["fixed"] ?: 0.0,
                oneOff = c["oneOff"] ?: 0.0, cost = c["cost"] ?: 0.0, profit = c["profit"] ?: 0.0,
                mpesa = sum(list.filter { it.src == "mpesa" }.map { it.amount }),
                manual = sum(list.filter { it.src == "manual" }.map { it.amount }),
                customers = list.mapNotNull { it.phone }.toSet().size,
                partial = from == today, ma7 = null
            ))
        }
        val withMa = series.mapIndexed { i, d ->
            if (d.partial) d else {
                val win = series.subList(Math.max(0, i - 6), i + 1)
                d.copy(ma7 = round1(sum(win.map { it.income }) / win.size))
            }
        }
        val daily = withMa.drop(6)
        val complete = withMa.filter { !it.partial }

        val rangeComplete = daily.filter { !it.partial }
        val n = rangeComplete.size
        val last7 = sum(complete.takeLast(7).map { it.income })
        val prev7 = sum(complete.dropLast(7).takeLast(7).map { it.income })
        var slope = 0.0
        if (n > 2) {
            val mx = (n - 1) / 2.0
            val my = sum(rangeComplete.map { it.income }) / n
            var num = 0.0; var den = 0.0
            rangeComplete.forEachIndexed { i, d ->
                num += (i - mx) * (d.income - my); den += (i - mx) * (i - mx)
            }
            slope = if (den != 0.0) num / den else 0.0
        }
        val wkChange = pct(last7, prev7)
        val direction = when {
            wkChange == null -> "up"
            wkChange > 5 -> "up"
            wkChange < -5 -> "down"
            else -> "flat"
        }

        data class Tot(val income: Double, val sales: Int)
        fun tot(list: List<Event>) = Tot(sum(list.map { it.amount }), list.size)

        val todayTot = tot(inRange(today, today + DAY))
        val yest = tot(inRange(today - DAY, today))
        val yestSoFar = tot(inRange(today - DAY, now - DAY + 1))
        val w7 = tot(inRange(now - 7 * DAY, now + 1))
        val w7prev = tot(inRange(now - 14 * DAY, now - 7 * DAY))
        val d30 = tot(inRange(now - 30 * DAY, now + 1))
        val d30prev = tot(inRange(now - 60 * DAY, now - 30 * DAY))
        val ms = monthStart(now)
        val pms = prevMonthStart(now)
        val month = tot(inRange(ms, now + 1))
        val prevMonthSoFar = tot(inRange(pms, Math.min(ms, pms + (now - ms) + 1)))
        val rangeList = inRange(first, today + DAY)
        val rangeTotal = tot(rangeList)
        val best = daily.maxByOrNull { it.income }?.takeIf { it.income > 0 }

        val firstSeen = LinkedHashMap<String, Long>()
        for (e in evs) { val p = e.phone ?: continue; if (!firstSeen.containsKey(p)) firstSeen[p] = e.t }
        val buyers = rangeList.mapNotNull { it.phone }.toSet()
        val fresh = buyers.count { (firstSeen[it] ?: Long.MAX_VALUE) >= first }

        val attempts = pay.allRecords().filter { it.createdAt >= first && it.status != "pending" }
        val successRate = if (attempts.isEmpty()) null else Math.round(attempts.count { it.status == "success" } * 100.0 / attempts.size).toInt()

        val wk0 = weekStart(now)
        data class Week(val from: Long, val weekStart: String, val income: Double, val sales: Int, val partial: Boolean, val changePct: Double?, val isNew: Boolean)
        val weeks = mutableListOf<Week>()
        for (i in 7 downTo 0) {
            val from = wk0 - i * 7 * DAY
            val t = tot(inRange(from, from + 7 * DAY))
            weeks.add(Week(from, dayKey(from), t.income, t.sales, i == 0, null, false))
        }
        val weekly = weeks.mapIndexed { i, w ->
            val prevIncome = if (i > 0) weeks[i - 1].income else 0.0
            val change = if (i == 0 || w.partial) null else pct(w.income, prevIncome)
            val isNew = !w.partial && i > 0 && prevIncome == 0.0 && w.income > 0
            w.copy(changePct = change, isNew = isNew)
        }

        val names = portal.tiers().associate { it.id to it.name }
        data class Mix(val tier: String, val name: String, var sales: Int, var income: Double)
        val mix = LinkedHashMap<String, Mix>()
        for (e in rangeList) {
            val m = mix.getOrPut(e.tier) { Mix(e.tier, names[e.tier] ?: e.tier, 0, 0.0) }
            m.sales++; m.income += e.amount
        }
        val packages = mix.values.sortedByDescending { it.income }.map { m ->
            buildJsonObject {
                put("tier", m.tier); put("name", m.name); put("sales", m.sales); put("income", round2(m.income))
                put("sharePct", if (rangeTotal.income > 0) Math.round(m.income / rangeTotal.income * 100).toInt() else 0)
            }
        }
        val hours = IntArray(24)
        for (e in rangeList) hours[hourOf(e.t)]++

        fun dayDetail(dateIn: String?): JsonObject {
            val okDate = dateIn != null && Regex("^\\d{4}-\\d{2}-\\d{2}$").matches(dateIn) &&
                try { Instant.parse(dateIn + "T00:00:00Z"); true } catch (_: Exception) { false }
            val k = if (okDate) dateIn!! else dayKey(now)
            val from = Instant.parse(k + "T00:00:00Z").toEpochMilli() - EAT
            val list = inRange(from, from + DAY)
            val by = LinkedHashMap<String, Mix>()
            for (e in list) {
                val m = by.getOrPut(e.tier) { Mix(e.tier, names[e.tier] ?: e.tier, 0, 0.0) }
                m.sales++; m.income += e.amount
            }
            val c = costsFor(from, list)
            val revenue = sum(list.map { it.amount })
            val profit = c["profit"] ?: 0.0
            return buildJsonObject {
                put("date", k)
                put("isToday", from == today)
                put("isFuture", from > today)
                put("revenue", round2(revenue))
                put("sales", list.size)
                put("customers", list.mapNotNull { it.phone }.toSet().size)
                put("packages", JsonArray(by.values.sortedByDescending { it.income }.map { m ->
                    buildJsonObject { put("tier", m.tier); put("name", m.name); put("sales", m.sales); put("income", round2(m.income)) }
                }))
                put("costs", buildJsonObject {
                    put("fees", c["fees"] ?: 0.0); put("sms", c["smsCost"] ?: 0.0); put("fixed", c["fixed"] ?: 0.0)
                    put("oneOff", c["oneOff"] ?: 0.0); put("total", c["cost"] ?: 0.0)
                })
                put("profit", profit)
            }
        }

        return buildJsonObject {
            put("tz", "Africa/Nairobi"); put("generatedAt", now); put("days", days); put("includeManual", includeManual)
            put("daily", JsonArray(daily.map { d ->
                buildJsonObject {
                    put("date", d.date); put("income", round2(d.income)); put("sales", d.sales)
                    put("fees", d.fees); put("smsCost", d.smsCost); put("fixed", d.fixed); put("oneOff", d.oneOff)
                    put("cost", d.cost); put("profit", d.profit); put("mpesa", round2(d.mpesa)); put("manual", round2(d.manual))
                    put("customers", d.customers); put("partial", d.partial); put("ma7", d.ma7)
                }
            }))
            put("trend", buildJsonObject {
                put("direction", direction)
                if (wkChange == null) put("weekChangePct", JsonNull) else put("weekChangePct", wkChange)
                put("slopePerDay", Math.round(slope)); put("last7Income", round2(last7)); put("prev7Income", round2(prev7))
            })
            put("kpis", buildJsonObject {
                put("today", buildJsonObject {
                    put("income", round2(todayTot.income)); put("sales", todayTot.sales)
                    put("yesterdaySoFar", round2(yestSoFar.income))
                    putPct("changePct", pct(todayTot.income, yestSoFar.income))
                })
                put("yesterday", buildJsonObject { put("income", round2(yest.income)); put("sales", yest.sales) })
                put("last7", buildJsonObject {
                    put("income", round2(w7.income)); put("sales", w7.sales); put("prevIncome", round2(w7prev.income))
                    putPct("changePct", pct(w7.income, w7prev.income))
                })
                put("last30", buildJsonObject {
                    put("income", round2(d30.income)); put("sales", d30.sales); put("prevIncome", round2(d30prev.income))
                    putPct("changePct", pct(d30.income, d30prev.income))
                })
                put("month", buildJsonObject {
                    put("income", round2(month.income)); put("sales", month.sales); put("prevMonthSoFar", round2(prevMonthSoFar.income))
                    putPct("changePct", pct(month.income, prevMonthSoFar.income))
                })
                put("range", buildJsonObject {
                    put("income", round2(rangeTotal.income)); put("sales", rangeTotal.sales)
                    put("avgPerDay", Math.round(rangeTotal.income / days))
                    put("avgSale", if (rangeTotal.sales > 0) Math.round(rangeTotal.income / rangeTotal.sales) else 0)
                })
                if (best == null) put("bestDay", JsonNull)
                else put("bestDay", buildJsonObject { put("date", best.date); put("income", round2(best.income)) })
                put("customers", buildJsonObject {
                    put("unique", buyers.size); put("new", fresh); put("returning", buyers.size - fresh)
                })
                if (successRate == null) put("successRate", JsonNull) else put("successRate", successRate)
            })
            put("finance", buildJsonObject {
                put("settings", finance.toJson(fin))
                put("configured", fin.mpesaFeePct > 0 || fin.smsUnitCostKsh > 0 || fin.dailyCostKsh > 0 || fin.expenses.isNotEmpty())
                put("today", moneyJson(financeOf(today, today + DAY)))
                put("yesterday", moneyJson(financeOf(today - DAY, today)))
                put("month", moneyJson(financeOf(monthStart(now), today + DAY)))
                put("range", moneyJson(financeOf(first, today + DAY)))
            })
            put("dayDetail", dayDetail(date))
            put("weekly", JsonArray(weekly.map { w ->
                buildJsonObject {
                    put("weekStart", w.weekStart); put("income", round2(w.income)); put("sales", w.sales); put("partial", w.partial)
                    if (w.changePct == null) put("changePct", JsonNull) else put("changePct", w.changePct)
                    put("isNew", w.isNew)
                }
            }))
            put("packages", JsonArray(packages))
            put("hours", JsonArray(hours.map { JsonPrimitive(it) }))
        }
    }

    private fun kotlinx.serialization.json.JsonObjectBuilder.putPct(key: String, v: Double?) {
        if (v == null) put(key, JsonNull) else put(key, v)
    }

}
