package com.synthnetgo

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.synthnetgo.server.PortalServer
import com.synthnetgo.ui.theme.SynthNetGoTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as SynthNetGoApp
        try {
            startForegroundService(Intent(this, PortalService::class.java))
        } catch (_: Exception) {
            // The server still starts from Application.onCreate.
        }
        setContent {
            SynthNetGoTheme {
                Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    HomeScreen(app)
                }
            }
        }
    }
}

private fun fetchConfig(): String {
    val url = URL("http://127.0.0.1:${PortalServer.PORT}/api/config")
    val conn = url.openConnection() as HttpURLConnection
    return try {
        conn.connectTimeout = 3000
        conn.readTimeout = 3000
        conn.requestMethod = "GET"
        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val body = stream?.bufferedReader()?.use { it.readText() } ?: ""
        "HTTP $code (${body.length} bytes)\n${body.take(600)}"
    } catch (t: Throwable) {
        "Request failed: ${t.javaClass.simpleName}: ${t.message}"
    } finally {
        conn.disconnect()
    }
}

@Composable
fun HomeScreen(app: SynthNetGoApp) {
    var serverText by remember { mutableStateOf("Starting server...") }
    var configText by remember { mutableStateOf("Checking /api/config ...") }
    var attempt by remember { mutableIntStateOf(0) }

    LaunchedEffect(attempt) {
        serverText = "Starting server..."
        configText = "Checking /api/config ..."
        val result = withContext(Dispatchers.IO) {
            val deadline = System.currentTimeMillis() + 8000
            while (System.currentTimeMillis() < deadline) {
                if (app.server.ready) break
                if (app.server.lastError != null) break
                Thread.sleep(200)
            }
            val serverState = if (app.server.ready) {
                "Server ready on port ${PortalServer.PORT}"
            } else {
                val err = app.server.lastError
                if (err != null) "Server failed:\n$err" else "Server did not start in 8 seconds"
            }
            val config = if (app.server.ready) fetchConfig() else "Not checked (server not ready)"
            serverState to config
        }
        serverText = result.first
        configText = result.second
        if (!app.server.ready && app.server.lastError == null) {
            serverText = "Server still starting... Tap Retry to start it again."
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(text = "SynthNetGo", style = MaterialTheme.typography.headlineMedium)
        Spacer(modifier = Modifier.height(12.dp))
        SelectionContainer {
            Text(text = serverText, style = MaterialTheme.typography.bodyMedium)
        }
        Spacer(modifier = Modifier.height(16.dp))
        Text(text = "/api/config result", style = MaterialTheme.typography.titleSmall)
        Spacer(modifier = Modifier.height(4.dp))
        SelectionContainer {
            Text(
                text = configText,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.fillMaxWidth()
            )
        }
        Spacer(modifier = Modifier.height(16.dp))
        Button(onClick = {
            app.startServer()
            attempt += 1
        }) {
            Text(text = if (app.server.ready) "Check again" else "Retry")
        }
    }
}
