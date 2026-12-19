# Phénix game-probe (PowerShell, Windows). Aucun droit admin requis.
#   $env:PHX_URL="https://status.exemple.fr"; $env:PHX_TOKEN="phx_pr_…"; $env:GAME="source"; $env:PORT="27015"; .\push.ps1
# GAME = minecraft (Server List Ping) | source (A2S_INFO : CS2, Rust, ARK, Garry's Mod…) | tcp | none
param(
  [string]$Url = $env:PHX_URL, [string]$Token = $env:PHX_TOKEN,
  [int]$Interval = $(if ($env:INTERVAL) { [int]$env:INTERVAL } else { 30 }),
  [string]$Game = $(if ($env:GAME) { $env:GAME.ToLower() } else { "tcp" }),
  [string]$TargetHost = $(if ($env:HOST) { $env:HOST } else { "127.0.0.1" }),
  [int]$Port = $(if ($env:PORT) { [int]$env:PORT } else { 0 }),
  [string]$Info = $env:INFO,
  [switch]$Once
)
if (-not $Url -or -not $Token) { Write-Error "PHX_URL et PHX_TOKEN sont requis"; exit 1 }
if ($Interval -lt 10) { $Interval = 10 }
if ($Port -eq 0) { if ($Game -eq "minecraft") { $Port = 25565 } elseif ($Game -eq "source") { $Port = 27015 } }

function Write-VarInt([int]$n) {
  $out = New-Object System.Collections.Generic.List[byte]
  do { $b = $n -band 0x7F; $n = $n -shr 7; if ($n -ne 0) { $b = $b -bor 0x80 }; $out.Add([byte]$b) } while ($n -ne 0)
  return ,$out.ToArray()
}
function Read-VarInt($stream) {
  $n = 0; $shift = 0
  do { $b = $stream.ReadByte(); if ($b -lt 0) { throw "connexion fermée" }; $n = $n -bor (($b -band 0x7F) -shl $shift); $shift += 7 } while ($b -band 0x80)
  return $n
}

function Get-Minecraft {
  $sw = [Diagnostics.Stopwatch]::StartNew(); $c = New-Object Net.Sockets.TcpClient
  try {
    if (-not $c.ConnectAsync($TargetHost, $Port).Wait(5000)) { throw "délai dépassé" }
    $s = $c.GetStream(); $s.ReadTimeout = 5000
    $h = [Text.Encoding]::UTF8.GetBytes($TargetHost)
    $data = [byte[]]((Write-VarInt 0) + (Write-VarInt 767) + (Write-VarInt $h.Length) + $h + [byte[]]@(($Port -shr 8), ($Port -band 255)) + (Write-VarInt 1))
    $pkt = [byte[]]((Write-VarInt $data.Length) + $data + [byte[]]@(1, 0))
    $s.Write($pkt, 0, $pkt.Length)
    [void](Read-VarInt $s); [void](Read-VarInt $s); $len = Read-VarInt $s
    $buf = New-Object byte[] $len; $read = 0
    while ($read -lt $len) { $r = $s.Read($buf, $read, $len - $read); if ($r -le 0) { break }; $read += $r }
    $j = [Text.Encoding]::UTF8.GetString($buf, 0, $read) | ConvertFrom-Json
    return @{ status = "up"; msg = "$($j.version.name)"; ping = $sw.ElapsedMilliseconds; players = $j.players.online; max = $j.players.max }
  } finally { $c.Dispose() }
}

function Get-Source {
  $u = New-Object Net.Sockets.UdpClient; $u.Client.ReceiveTimeout = 5000
  try {
    $req = [byte[]](@(0xFF, 0xFF, 0xFF, 0xFF, 0x54) + [Text.Encoding]::ASCII.GetBytes("Source Engine Query") + @(0))
    $sw = [Diagnostics.Stopwatch]::StartNew(); $ep = New-Object Net.IPEndPoint ([Net.IPAddress]::Any), 0
    [void]$u.Send($req, $req.Length, $TargetHost, $Port); $m = $u.Receive([ref]$ep)
    if ($m[4] -eq 0x41) { $r2 = [byte[]]($req + $m[5..8]); [void]$u.Send($r2, $r2.Length, $TargetHost, $Port); $m = $u.Receive([ref]$ep) }
    if ($m[4] -ne 0x49) { throw "réponse A2S inattendue" }
    $i = 6; $parts = @()
    for ($k = 0; $k -lt 4; $k++) { $e = [Array]::IndexOf($m, [byte]0, $i); $parts += [Text.Encoding]::UTF8.GetString($m, $i, $e - $i); $i = $e + 1 }
    $i += 2
    return @{ status = "up"; msg = "$($parts[0]) · $($parts[1])"; ping = $sw.ElapsedMilliseconds; players = $m[$i]; max = $m[$i + 1] }
  } finally { $u.Dispose() }
}

function Get-Tcp {
  $sw = [Diagnostics.Stopwatch]::StartNew(); $c = New-Object Net.Sockets.TcpClient
  try {
    if ($c.ConnectAsync($TargetHost, $Port).Wait(5000) -and $c.Connected) { return @{ status = "up"; msg = "port $Port ouvert"; ping = $sw.ElapsedMilliseconds } }
    return @{ status = "down"; msg = "port $Port fermé" }
  } finally { $c.Dispose() }
}

function Send-Beat {
  try {
    if ($Game -eq "none" -or $Port -eq 0) { $r = @{ status = "up"; msg = "en vie" } }
    elseif ($Game -eq "minecraft") { $r = Get-Minecraft }
    elseif ($Game -eq "source") { $r = Get-Source }
    else { $r = Get-Tcp }
  } catch { $r = @{ status = "down"; msg = ("" + $(if ($_.Exception.InnerException) { $_.Exception.InnerException.Message } else { $_.Exception.Message })) } }
  $q = [ordered]@{ token = $Token; status = $r.status; msg = $r.msg }
  if ($r.ping -ne $null) { $q.ping = $r.ping }
  if ($r.players -ne $null) { $q.players = $r.players }
  if ($r.max -ne $null) { $q.max_players = $r.max }
  if ($Info) { $q.info = $Info }
  $qs = ($q.GetEnumerator() | ForEach-Object { "$($_.Key)=$([uri]::EscapeDataString([string]$_.Value))" }) -join "&"
  try { Invoke-RestMethod -Uri "$($Url.TrimEnd('/'))/api/probe/push?$qs" -TimeoutSec 10 | Out-Null }
  catch { Write-Warning "$(Get-Date -Format s) envoi impossible : $($_.Exception.Message)" }
}

Write-Host "Phénix game-probe · $Game $($TargetHost):$Port -> $Url toutes les $Interval s"
if ($Once) { Send-Beat; exit 0 }
while ($true) { Send-Beat; Start-Sleep -Seconds $Interval }
