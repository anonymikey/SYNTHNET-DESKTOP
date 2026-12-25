package com.synthnetgo

import android.app.Application
import com.synthnetgo.server.PortalServer

class SynthNetGoApp : Application() {
    lateinit var server: PortalServer
        private set

    override fun onCreate() {
        super.onCreate()
        server = PortalServer(this)
        Thread { server.start() }.apply { isDaemon = true; start() }
    }
}