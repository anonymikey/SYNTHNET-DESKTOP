package com.synthnetgo

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

/**
 * Keeps the app process alive while the portal server runs.
 * Without a foreground service, Android can freeze or kill the app when the
 * user opens the browser to visit the portal, and requests then time out.
 */
class PortalService : Service() {
    override fun onCreate() {
        super.onCreate()
        createChannel()
        val app = application as SynthNetGoApp
        app.startServer()

        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("SynthNetGo")
            .setContentText("Portal server is running. Start the paid hotspot in the dashboard to turn the gate ON.")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        (application as SynthNetGoApp).startServer()
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Portal server",
                NotificationManager.IMPORTANCE_LOW
            )
            channel.description = "Shows when the local portal server is running."
            val manager = getSystemService(NotificationManager::class.java)
            manager?.createNotificationChannel(channel)
        }
    }

    companion object {
        private const val CHANNEL_ID = "synthnetgo-server"
        private const val NOTIFICATION_ID = 1
    }
}
