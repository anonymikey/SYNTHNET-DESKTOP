package com.synthnetgo

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity

/**
 * Launcher entry point. It starts the portal service and opens the admin dashboard.
 * Only the dashboard can start the paid hotspot, and it always starts with the gate.
 */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        try {
            startForegroundService(Intent(this, PortalService::class.java))
        } catch (_: Exception) {
            // The server still starts from Application.onCreate.
        }
        startActivity(Intent(this, AdminActivity::class.java))
        finish()
    }
}
