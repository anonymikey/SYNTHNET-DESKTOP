package com.synthnetgo

import android.app.Application
import com.synthnetgo.server.PortalServer

class SynthNetGoApp : Application() {
    lateinit var server: PortalServer
        private set
    private var serverThread: Thread? = null
        private set

    override fun onCreate() {
        super.onCreate()
        server = PortalServer(this)
        startServer()
    }

    @Synchronized
    fun startServer() {
        if (server.ready) return
        if (serverThread?.isAlive == true) return
        serverThread = Thread { server.start() }.apply {
            name = "synthnetgo-server"
            isDaemon = true
            start()
        }
    }
}
