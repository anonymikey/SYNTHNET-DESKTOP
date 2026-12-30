package com.synthnetgo.data

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Shader
import android.graphics.Typeface
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.synthnetgo.AdminActivity
import com.synthnetgo.R
import com.synthnetgo.util.arr
import com.synthnetgo.util.bool
import com.synthnetgo.util.int
import com.synthnetgo.util.long
import com.synthnetgo.util.obj
import com.synthnetgo.util.str
import kotlinx.serialization.json.JsonObject
import java.util.concurrent.Executors

/**
 * Mirrors unread activity from EventsService to the Android notification shade.
 *
 * One child notification is posted for each recent unread activity. A group summary
 * shows the total unread count, and the same count is set as the launcher badge number.
 * Reading or clearing items in the dashboard also updates the native notifications.
 */
class NativeNotifications(context: Context, private val events: EventsService) {
    companion object {
        const val CHANNEL_ID = "synthnetgo-activity"
        const val GROUP_KEY = "synthnetgo.activity"
        const val SUMMARY_ID = 7000
        private const val CHILD_BASE = 10000
        private const val MAX_CHILDREN = 30
        private const val PREFS = "synthnetgo-native-notifs"
        private const val KEY_POSTED = "posted_children"

        const val EXTRA_OPEN_NOTIFICATIONS = "com.synthnetgo.OPEN_NOTIFICATIONS"
        const val EXTRA_READ_EVENT_ID = "com.synthnetgo.READ_EVENT_ID"
        const val ACTION_MARK_ALL = "com.synthnetgo.action.MARK_ALL_READ"
        const val ACTION_MARK_EVENT = "com.synthnetgo.action.MARK_EVENT_READ"

        /** True when the operator blocked the app or the activity channel in Android settings. */
        fun channelBlocked(context: Context): Boolean {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
            return try {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return false
                val ch = nm.getNotificationChannel(CHANNEL_ID) ?: return false
                ch.importance == NotificationManager.IMPORTANCE_NONE
            } catch (_: Throwable) { false }
        }

        private const val CYAN = 0xFF22D3EE.toInt()
        private val LEVEL_COLORS = mapOf(
            "info" to CYAN,
            "success" to 0xFF34D399.toInt(),
            "warning" to 0xFFFBBF24.toInt(),
            "critical" to 0xFFFB7185.toInt()
        )
        private val CATEGORY_ORDER = listOf("payments", "customers", "outage", "sms", "security", "admin", "system", "updates")
        private val CATEGORY_LABELS = mapOf(
            "payments" to "Payments", "customers" to "Customers", "outage" to "Outages", "sms" to "SMS",
            "security" to "Security", "admin" to "Admin", "system" to "System", "updates" to "Updates"
        )
        private val CATEGORY_GLYPHS = mapOf(
            "payments" to "KES", "customers" to "C", "outage" to "!", "sms" to "SMS",
            "security" to "SEC", "admin" to "ADM", "system" to "SYS", "updates" to "UP"
        )
        private val CATEGORY_COLORS = mapOf(
            "payments" to (0xFF4F46E5.toInt() to 0xFF22D3EE.toInt()),
            "customers" to (0xFF047857.toInt() to 0xFF34D399.toInt()),
            "outage" to (0xFFBE123C.toInt() to 0xFFFB923C.toInt()),
            "sms" to (0xFF1D4ED8.toInt() to 0xFF38BDF8.toInt()),
            "security" to (0xFF9F1239.toInt() to 0xFFFB7185.toInt()),
            "admin" to (0xFF334155.toInt() to 0xFF94A3B8.toInt()),
            "system" to (0xFF0E7490.toInt() to 0xFF67E8F9.toInt()),
            "updates" to (0xFF15803D.toInt() to 0xFFA3E635.toInt())
        )
    }

    private val appContext = context.applicationContext
    private val manager = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    private val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val executor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "synthnetgo-native-notifs").apply { isDaemon = true }
    }
    private val iconCache = HashMap<String, Bitmap>()
    private val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    @Volatile
    private var attached = false

    init {
        ensureChannel()
    }

    /** Connect to EventsService. Safe to call more than once. */
    fun attach() {
        if (attached) return
        attached = true
        events.onActivity = { item ->
            val id = item.long("id") ?: 0L
            if (id > 0) executor.execute { syncInternal(alertItemId = id) }
        }
        events.onChanged = { executor.execute { syncInternal(alertItemId = null) } }
        refresh()
    }

    /** Rebuild native notifications without sound or pop-up. Call when permission or app state changes. */
    fun refresh() {
        executor.execute { syncInternal(alertItemId = null) }
    }

    /** Add three test events so the operator can see the heads-up card, total count and badge. */
    fun sendTest() {
        executor.execute {
            events.emit("payments", "success", "Test notification 1 of 3", "Payment alerts look like this.", force = true, notify = false)
            events.emit("customers", "info", "Test notification 2 of 3", "Customer alerts look like this.", force = true, notify = false)
            events.emit("system", "warning", "Test notification 3 of 3", "This is a test. Tap to open the dashboard, or swipe to clear.", force = true)
        }
    }

    fun markEventRead(eventId: Long) {
        executor.execute {
            events.markRead(listOf(eventId), all = false, category = null)
            syncInternal(alertItemId = null)
        }
    }

    fun markAllRead() {
        executor.execute {
            events.markRead(null, all = true, category = null)
            syncInternal(alertItemId = null)
        }
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(CHANNEL_ID, "Activity alerts", NotificationManager.IMPORTANCE_HIGH)
        channel.description = "Payments, customers, security, SMS and app updates."
        channel.enableLights(true)
        channel.lightColor = CYAN
        channel.enableVibration(true)
        channel.vibrationPattern = longArrayOf(0, 180, 90, 180)
        channel.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        channel.setShowBadge(true)
        val sound = Uri.parse(Settings.System.DEFAULT_NOTIFICATION_URI.toString())
        val attrs = AudioAttributes.Builder()
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
            .build()
        channel.setSound(sound, attrs)
        manager.createNotificationChannel(channel)
    }

    private fun allowed(): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(appContext, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return false
        if (!NotificationManagerCompat.from(appContext).areNotificationsEnabled()) return false
        return !channelBlocked(appContext)
    }

    private fun postedIds(): Set<Int> =
        prefs.getStringSet(KEY_POSTED, emptySet())?.mapNotNull { it.toIntOrNull() }?.toSet() ?: emptySet()

    private fun rememberPosted(ids: Set<Int>) {
        prefs.edit().putStringSet(KEY_POSTED, ids.map { it.toString() }.toSet()).apply()
    }

    private fun childId(eventId: Long): Int = CHILD_BASE + (eventId % 90000L).toInt()

    private fun cancelAll() {
        manager.cancel(SUMMARY_ID)
        for (id in postedIds()) manager.cancel(id)
        rememberPosted(emptySet())
    }

    @SuppressLint("MissingPermission")
    private fun syncInternal(alertItemId: Long?) {
        if (!allowed()) return
        val counts = events.counts()
        val total = counts.int("unread") ?: 0
        if (total <= 0) {
            cancelAll()
            return
        }
        val unread = events.list(limit = 60, unread = true).arr("items")?.mapNotNull { it as? JsonObject } ?: emptyList()
        if (unread.isEmpty()) {
            cancelAll()
            return
        }
        val byCategory = counts.obj("byCategory") ?: JsonObject(emptyMap())
        val children = unread.take(MAX_CHILDREN)
        val desired = HashSet<Int>()
        for (item in children) {
            val eventId = item.long("id") ?: continue
            val id = childId(eventId)
            desired.add(id)
            val category = item.str("category") ?: "system"
            val categoryUnread = byCategory.int(category) ?: 1
            val alert = alertItemId != null && eventId == alertItemId && item.bool("read") != true
            manager.notify(id, buildItem(item, eventId, category, categoryUnread, alert))
        }
        val old = postedIds()
        for (id in old) if (!desired.contains(id)) manager.cancel(id)
        rememberPosted(desired)
        manager.notify(SUMMARY_ID, buildSummary(counts, total, unread, byCategory))
    }

    private fun buildItem(
        item: JsonObject, eventId: Long, category: String, categoryUnread: Int, alert: Boolean
    ): Notification {
        val rawTitle = item.str("title") ?: "New activity"
        val count = item.int("count") ?: 1
        val title = if (count > 1) "$rawTitle \u00d7$count" else rawTitle
        val message = item.str("message") ?: ""
        val text = message.ifBlank { "Tap to open the dashboard." }
        val label = CATEGORY_LABELS[category] ?: "Activity"
        val accent = LEVEL_COLORS[item.str("level") ?: "info"] ?: CYAN
        val id = childId(eventId)

        val openIntent = Intent(appContext, AdminActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(EXTRA_OPEN_NOTIFICATIONS, true)
            putExtra(EXTRA_READ_EVENT_ID, eventId)
        }
        val contentIntent = PendingIntent.getActivity(appContext, id, openIntent, pendingFlags)

        val markIntent = Intent(appContext, NativeNotificationReceiver::class.java).apply {
            action = ACTION_MARK_EVENT
            putExtra(EXTRA_READ_EVENT_ID, eventId)
        }
        val markIntentPending = PendingIntent.getBroadcast(appContext, id, markIntent, pendingFlags)

        val builder = NotificationCompat.Builder(appContext, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_synthnetgo)
            .setLargeIcon(categoryIcon(category))
            .setColor(accent)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(if (message.isBlank()) text else "$message\n\n$label \u00b7 $categoryUnread unread"))
            .setSubText("$label \u00b7 $categoryUnread unread")
            .setWhen(item.long("ts") ?: System.currentTimeMillis())
            .setShowWhen(true)
            .setTicker(title)
            .setCategory(NotificationCompat.CATEGORY_EVENT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setGroup(GROUP_KEY)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setAutoCancel(true)
            .setOnlyAlertOnce(!alert)
            .setContentIntent(contentIntent)
            .setDeleteIntent(markIntentPending)
            .addAction(R.drawable.ic_stat_check, "Mark read", markIntentPending)
        if (!alert) builder.setSilent(true)
        return builder.build()
    }

    private fun buildSummary(
        counts: JsonObject, total: Int, unread: List<JsonObject>, byCategory: JsonObject
    ): Notification {
        val latest = unread.firstOrNull()
        val breakdown = CATEGORY_ORDER.mapNotNull { cat ->
            val n = byCategory.int(cat) ?: 0
            if (n > 0) "${CATEGORY_LABELS[cat] ?: cat} $n" else null
        }.joinToString(" \u00b7 ")
        val single = total == 1 && latest != null
        val title = if (single) (latest?.str("title") ?: "New activity") else "SynthNetGo \u00b7 $total unread"
        val text = if (single) {
            (latest?.str("message") ?: "").ifBlank { "Tap to open the dashboard." }
        } else {
            breakdown.ifBlank { "$total new notifications" }
        }

        val inbox = NotificationCompat.InboxStyle().setBigContentTitle(title)
        val shown = unread.take(5)
        for (x in shown) {
            val cat = x.str("category") ?: "system"
            inbox.addLine("${CATEGORY_LABELS[cat] ?: "Activity"}: ${x.str("title") ?: "Activity"}")
        }
        val hidden = total - shown.size
        inbox.setSummaryText(if (hidden > 0) "+$hidden more" else "SynthNetGo")

        val accent = LEVEL_COLORS[counts.str("topLevel") ?: "info"] ?: CYAN
        val openIntent = Intent(appContext, AdminActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(EXTRA_OPEN_NOTIFICATIONS, true)
        }
        val contentIntent = PendingIntent.getActivity(appContext, SUMMARY_ID, openIntent, pendingFlags)
        val markAllIntent = Intent(appContext, NativeNotificationReceiver::class.java).apply {
            action = ACTION_MARK_ALL
        }
        val markAllPending = PendingIntent.getBroadcast(appContext, SUMMARY_ID, markAllIntent, pendingFlags)

        return NotificationCompat.Builder(appContext, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_synthnetgo)
            .setLargeIcon(brandIcon())
            .setColor(accent)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(inbox)
            .setSubText("SynthNetGo")
            .setNumber(total)
            .setBadgeIconType(NotificationCompat.BADGE_ICON_SMALL)
            .setWhen(latest?.long("ts") ?: System.currentTimeMillis())
            .setShowWhen(true)
            .setCategory(NotificationCompat.CATEGORY_EVENT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setGroup(GROUP_KEY)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setAutoCancel(false)
            .setOnlyAlertOnce(true)
            .setContentIntent(contentIntent)
            .setDeleteIntent(markAllPending)
            .addAction(R.drawable.ic_stat_check, "Mark all read", markAllPending)
            .build()
    }

    // ---------- stylish large icons (generated on device) ----------

    private fun categoryIcon(category: String): Bitmap {
        val key = "cat:$category"
        synchronized(iconCache) { iconCache[key]?.let { return it } }
        val colors = CATEGORY_COLORS[category] ?: (0xFF0E7490.toInt() to 0xFF67E8F9.toInt())
        val bitmap = gradientDisc(colors.first, colors.second)
        val canvas = Canvas(bitmap)
        val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            typeface = Typeface.create("sans-serif-black", Typeface.BOLD)
            textAlign = Paint.Align.CENTER
            textSize = if ((CATEGORY_GLYPHS[category] ?: "").length >= 3) 36f else 54f
        }
        val glyph = CATEGORY_GLYPHS[category] ?: "!"
        val width = text.measureText(glyph)
        if (width > 92f) text.textSize *= 92f / width
        val metrics = text.fontMetrics
        val baseline = 64f - (metrics.ascent + metrics.descent) / 2f
        canvas.drawText(glyph, 64f, baseline, text)
        synchronized(iconCache) { iconCache[key] = bitmap }
        return bitmap
    }

    private fun brandIcon(): Bitmap {
        synchronized(iconCache) { iconCache["brand"]?.let { return it } }
        val bitmap = gradientDisc(0xFF052E2B.toInt(), 0xFF0E7490.toInt())
        val canvas = Canvas(bitmap)
        val bolt = Path().apply {
            moveTo(72f, 18f)
            lineTo(38f, 70f)
            lineTo(60f, 70f)
            lineTo(54f, 110f)
            lineTo(92f, 56f)
            lineTo(68f, 56f)
            close()
        }
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(38f, 18f, 92f, 110f, 0xFFA3E635.toInt(), 0xFF22D3EE.toInt(), Shader.TileMode.CLAMP)
        }
        canvas.drawPath(bolt, paint)
        synchronized(iconCache) { iconCache["brand"] = bitmap }
        return bitmap
    }

    private fun gradientDisc(start: Int, end: Int): Bitmap {
        val bitmap = Bitmap.createBitmap(128, 128, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(10f, 6f, 118f, 122f, start, end, Shader.TileMode.CLAMP)
        }
        canvas.drawCircle(64f, 64f, 60f, paint)
        val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 3f
            color = Color.argb(64, 255, 255, 255)
        }
        canvas.drawCircle(64f, 64f, 57f, ring)
        return bitmap
    }
}
