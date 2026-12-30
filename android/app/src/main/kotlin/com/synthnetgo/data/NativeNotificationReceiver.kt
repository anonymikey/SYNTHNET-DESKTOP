package com.synthnetgo.data

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.synthnetgo.SynthNetGoApp

/** Handles "Mark read" and "Mark all read" actions on native notifications. */
class NativeNotificationReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as? SynthNetGoApp ?: return
        when (intent.action) {
            NativeNotifications.ACTION_MARK_ALL -> app.server.nativeNotifs.markAllRead()
            NativeNotifications.ACTION_MARK_EVENT -> {
                val id = intent.getLongExtra(NativeNotifications.EXTRA_READ_EVENT_ID, -1L)
                if (id > 0) app.server.nativeNotifs.markEventRead(id)
            }
        }
    }
}
