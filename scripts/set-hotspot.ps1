# Controls the native Windows Mobile Hotspot via the WinRT NetworkOperatorTetheringManager API.
# Must run under Windows PowerShell 5.1 (powershell.exe), NOT pwsh 7.
param(
  [ValidateSet('status','apply','start','stop')][string]$Action = 'status',
  [string]$Ssid = 'SYNTHNET_VOUCHER_HOTSPOT',
  [string]$Password = '12345678'
)
$ErrorActionPreference = 'Stop'
$script:LastTetheringStatus = $null
$script:ConnectionProfileName = $null
$script:ConnectionLevel = $null

function Emit($ok, $msg, $tm) {
  $state = $null; $name = $null; $clients = $null
  if ($tm) {
    try { $state = $tm.TetheringOperationalState.ToString() } catch {}
    try { $name = $tm.GetCurrentAccessPointConfiguration().Ssid } catch {}
    try { $clients = $tm.ClientCount } catch {}
  }
  [pscustomobject]@{
    ok = $ok; message = $msg; state = $state; ssid = $name; clients = $clients
    tetheringStatus = $script:LastTetheringStatus
    internetProfile = $script:ConnectionProfileName
    connectivity = $script:ConnectionLevel
  } | ConvertTo-Json -Compress
}

function AwaitOp($op) {
  $t = $asTaskOp.MakeGenericMethod($resultType).Invoke($null, @($op))
  try { [void]$t.Wait(-1) } catch { throw $t.Exception.GetBaseException().Message }
  $t.Result
}
function AwaitAct($act) {
  $t = $asTaskAct.Invoke($null, @($act))
  try { [void]$t.Wait(-1) } catch { throw $t.Exception.GetBaseException().Message }
}
function StatusHint($status) {
  switch ($status) {
    'WiFiDeviceOff' { return 'Turn on Wi-Fi and confirm the wireless adapter is enabled in Settings > Network & internet.' }
    'NetworkLimitedConnectivity' { return 'Check that the selected internet connection is online; after Windows Update, reconnect the uplink and retry.' }
    'OperationInProgress' { return 'Windows is still changing the hotspot state. Wait briefly, then retry.' }
    'RadioRestriction' { return 'The Wi-Fi radio or selected hotspot band is restricted. In Windows Mobile Hotspot settings, use an available band.' }
    'BandInterference' { return 'The hotspot band conflicts with the current Wi-Fi connection band. Change the hotspot band in Windows Mobile Hotspot settings.' }
    'EntitlementCheckTimeout' { return 'Windows could not check tethering availability. Check connectivity and retry.' }
    'EntitlementCheckFailure' { return 'Windows or the mobile operator has disallowed tethering for this connection.' }
    default { return 'Check Windows Settings > Network & internet > Mobile hotspot and confirm the Wi-Fi adapter and internet connection are available.' }
  }
}
function StartTetheringReliable($tm) {
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    $r = AwaitOp ($tm.StartTetheringAsync())
    $script:LastTetheringStatus = $r.Status.ToString()
    if ($r.Status -eq 'Success' -or $r.Status -eq 'AlreadyOn') { return $r }
    if ($r.Status -eq 'OperationInProgress') {
      # Windows can briefly retain the previous tethering state after boot, driver reload, or an update.
      for ($wait = 0; $wait -lt 5; $wait++) {
        Start-Sleep -Seconds 1
        if ($tm.TetheringOperationalState.ToString() -eq 'On') { $script:LastTetheringStatus = 'Success'; return $r }
      }
      continue
    }
    $extra = if ($r.AdditionalErrorMessage) { ' ' + $r.AdditionalErrorMessage } else { '' }
    throw "Start failed: $($r.Status).$extra"
  }
  throw "Start failed: OperationInProgress. $(StatusHint 'OperationInProgress')"
}

$tm = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  [void][Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType = WindowsRuntime]
  [void][Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager, Windows.Networking.NetworkOperators, ContentType = WindowsRuntime]
  [void][Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult, Windows.Networking.NetworkOperators, ContentType = WindowsRuntime]

  $ext = [System.WindowsRuntimeSystemExtensions].GetMethods()
  $asTaskOp  = ($ext | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
  $asTaskAct = ($ext | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]
  $resultType = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult]

  # Windows networking components may still be restoring profiles just after an update/reboot.
  $conn = $null
  for ($attempt = 1; $attempt -le 5; $attempt++) {
    $conn = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
    if ($conn) { break }
    if ($attempt -lt 5) { Start-Sleep -Seconds 2 }
  }
  if (-not $conn) { throw 'Windows has not exposed an internet connection profile yet. Reconnect the uplink, wait for Windows networking to finish starting, then retry.' }
  $script:ConnectionProfileName = $conn.ProfileName
  try { $script:ConnectionLevel = $conn.GetNetworkConnectivityLevel().ToString() } catch {}
  $tm = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager]::CreateFromConnectionProfile($conn)

  switch ($Action) {
    'status' { Emit $true 'ok' $tm; break }
    'stop' {
      if ($tm.TetheringOperationalState -eq 'On') {
        $r = AwaitOp ($tm.StopTetheringAsync())
        $script:LastTetheringStatus = $r.Status.ToString()
        if ($r.Status -ne 'Success') { throw "Stop failed: $($r.Status) $($r.AdditionalErrorMessage)" }
      }
      Emit $true 'Hotspot stopped.' $tm; break
    }
    'start' {
      if ($tm.TetheringOperationalState -eq 'On') { Emit $true 'Hotspot already running.' $tm; break }
      [void](StartTetheringReliable $tm)
      Emit $true 'Hotspot running.' $tm; break
    }
    'apply' {
      if ($Ssid.Length -lt 1 -or $Ssid.Length -gt 32) { throw 'SSID must be 1-32 characters.' }
      if ($Password.Length -lt 8 -or $Password.Length -gt 63) { throw 'Password must be 8-63 characters (WPA2 minimum is 8).' }
      if ($tm.TetheringOperationalState -eq 'On') {
        $stop = AwaitOp ($tm.StopTetheringAsync())
        $script:LastTetheringStatus = $stop.Status.ToString()
        if ($stop.Status -ne 'Success') { throw "Could not stop the existing hotspot before applying settings: $($stop.Status) $($stop.AdditionalErrorMessage)" }
      }
      $cfg = $tm.GetCurrentAccessPointConfiguration()
      $cfg.Ssid = $Ssid
      $cfg.Passphrase = $Password
      AwaitAct ($tm.ConfigureAccessPointAsync($cfg))
      [void](StartTetheringReliable $tm)
      Emit $true "Hotspot renamed to '$Ssid' and started." $tm; break
    }
  }
} catch {
  $message = $_.Exception.GetBaseException().Message
  if ($script:LastTetheringStatus) { $message += " Windows status: $($script:LastTetheringStatus). $(StatusHint $script:LastTetheringStatus)" }
  Emit $false $message $tm
  exit 1
}
