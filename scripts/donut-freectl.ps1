# DonutOS control: status | start | stop | restart | token | doctor | backup | restore
param(
  [Parameter(Position = 0)][string]$Action = "status",
  [string]$Base,
  [string]$BackupDir,
  [switch]$AllowLegacySnapshot
)
$ErrorActionPreference = 'SilentlyContinue'
if (-not $Base) { $Base = Split-Path -Parent $MyInvocation.MyCommand.Path }
# Normalize: callers from POSIX shells pass forward slashes, which never match
# the backslashed Win32_Process ExecutablePath in the probes below.
$Base = [System.IO.Path]::GetFullPath($Base)
$exe       = Join-Path $Base 'DonutOS.exe'
$tokenFile = Join-Path $Base 'config\automation-token.txt'
$settingsF = Join-Path $Base 'data\settings\app_settings.json'
# The portable data tree can contain active databases. Never kill a running
# session for a backup/restore or declare a partial copy successful.
if ($Action -in @('backup', 'restore')) {
  $ErrorActionPreference = 'Stop'
  function Is-Within([string]$Path, [string]$Parent) {
    $cmp = [StringComparison]::OrdinalIgnoreCase
    return $Path.Equals($Parent, $cmp) -or $Path.StartsWith($Parent.TrimEnd('\') + '\', $cmp)
  }
  function Assert-NoLinks([string]$Path) {
    for ($cursor = [IO.Path]::GetFullPath($Path); $cursor; ) {
      if (Test-Path -LiteralPath $cursor) {
        if (([IO.File]::GetAttributes($cursor) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
          throw "Cannot use a linked snapshot or data path: $cursor"
        }
      }
      $parent = [IO.Directory]::GetParent($cursor)
      $cursor = if ($parent) { $parent.FullName } else { $null }
    }
  }
  # Guard only executables shipped in this portable installation. Keep
  # exclusive read handles through the copy and restore, without killing apps.
  function Protect-PortableImages([string]$Root, $Handles) {
    $images = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    function Hold-Image([string]$Image) {
      Assert-NoLinks $Image
      if ([IO.File]::Exists($Image)) {
        try { $Handles.Add([IO.File]::Open($Image, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)) }
        catch { throw "Close this DonutOS installation and its profiles before $Action." }
        [void]$images.Add($Image)
      }
    }
    foreach ($leaf in @('DonutOS.exe','donut-proxy.exe','xray.exe')) {
      Hold-Image (Join-Path $Root $leaf)
    }
    $engines = Join-Path $Root 'data\binaries'
    Assert-NoLinks $engines
    if ([IO.Directory]::Exists($engines)) {
      $dirs = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
      $dirs.Push([IO.DirectoryInfo]$engines)
      while ($dirs.Count) {
        foreach ($entry in $dirs.Pop().EnumerateFileSystemInfos()) {
          if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'Cannot guard a linked engine location. Close the app and use a local installation.'
          }
          if ($entry -is [IO.DirectoryInfo]) { $dirs.Push($entry) }
          elseif ($entry.Name -in @('wayfern.exe','camoufox.exe','chrome.exe','chromium.exe','firefox.exe')) {
            Hold-Image $entry.FullName
          }
        }
      }
    }
    # On a system that allows a mapped image to be opened, also look for
    # already running images. An uninspectable *unrelated* Chrome is not a
    # reason to block: the readable handles above are for our exact images.
    $names = @($images | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($_) } | Sort-Object -Unique)
    foreach ($name in $names) {
      foreach ($p in [Diagnostics.Process]::GetProcessesByName($name)) {
        try {
          $image = $null
          try { $image = $p.MainModule.FileName } catch { }
          if ($image -and $images.Contains($image)) { throw "Close this DonutOS installation and its profiles before $Action." }
        } finally { $p.Dispose() }
      }
    }
  }
  function Snapshot-Hash([IO.Stream]$Stream) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($Stream)).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose(); $Stream.Dispose() }
  }
  function Tree-Digest([hashtable]$Counts) {
    [string[]]$entries = $Counts.Entries.ToArray()
    [Array]::Sort($entries, [StringComparer]::Ordinal)
    $bytes = [Text.Encoding]::UTF8.GetBytes([string]::Join([char]0, $entries))
    return Snapshot-Hash ([IO.MemoryStream]::new($bytes))
  }
  function Copy-SnapshotTree([string]$Source, [string]$Dest, [hashtable]$Counts, [string]$Relative) {
    [void][IO.Directory]::CreateDirectory($Dest)
    foreach ($item in ([IO.DirectoryInfo]$Source).EnumerateFileSystemInfos()) {
      if (-not $Relative -and $item.Name -eq 'binaries') { continue } # installed engines, not profile data
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw 'A linked item in portable data cannot be copied safely.'
      }
      $out = Join-Path $Dest $item.Name
      $key = if ($Relative) { "$Relative/$($item.Name)" } else { $item.Name }
      if ($item -is [IO.DirectoryInfo]) {
        $Counts.Entries.Add('D:' + $key)
        Copy-SnapshotTree $item.FullName $out $Counts $key
      } else {
        $length = $item.Length
        $stamp = $item.LastWriteTimeUtc
        $copied = $item.CopyTo($out, $false)
        $item.Refresh()
        if ($copied.Length -ne $length -or $item.Length -ne $length -or $item.LastWriteTimeUtc -ne $stamp) {
          throw 'Data changed during the copy. No complete snapshot was accepted.'
        }
        $Counts.Entries.Add('F:' + (Snapshot-Hash ([IO.File]::OpenRead($out))) + ':' + $key)
        $Counts.Files++
        $Counts.Bytes += $length
      }
    }
  }
  # The injectable rename is internal for deterministic I/O-failure testing;
  # it is not a command-line option.
  function Install-SnapshotData([string]$Data, [string]$Next, [string]$Prev,
      [scriptblock]$Rename = {param($from,$to)
        if ([IO.Directory]::Exists($from)) { [IO.Directory]::Move($from,$to) }
        else { [IO.File]::Move($from,$to) }
      }) {
    $oldMoved = [Collections.Generic.Stack[string]]::new()
    $newMoved = [Collections.Generic.Stack[string]]::new()
    $hadData = [IO.Directory]::Exists($Data)
    $createdData = $false
    try {
      if ($hadData) {
        [void][IO.Directory]::CreateDirectory($Prev)
        foreach ($item in ([IO.DirectoryInfo]$Data).GetFileSystemInfos()) {
          if ($item.Name -eq 'binaries') { continue } # the engine root and guards never move
          if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Refusing to move linked profile data.' }
          & $Rename $item.FullName (Join-Path $Prev $item.Name)
          $oldMoved.Push($item.Name)
        }
      } else {
        [void][IO.Directory]::CreateDirectory($Data)
        $createdData = $true
      }
      foreach ($item in ([IO.DirectoryInfo]$Next).GetFileSystemInfos()) {
        & $Rename $item.FullName (Join-Path $Data $item.Name)
        $newMoved.Push($item.Name)
      }
      return $hadData
    } catch {
      $cause = $_
      try {
        while ($newMoved.Count) {
          $leaf = $newMoved.Pop()
          & $Rename (Join-Path $Data $leaf) (Join-Path $Next $leaf)
        }
        while ($oldMoved.Count) {
          $leaf = $oldMoved.Pop()
          & $Rename (Join-Path $Prev $leaf) (Join-Path $Data $leaf)
        }
        if ([IO.Directory]::Exists($Prev)) { [IO.Directory]::Delete($Prev, $false) }
        if ($createdData) { [IO.Directory]::Delete($Data, $false) }
      } catch {
        $fatal = [IO.IOException]::new("Restore rollback needs manual recovery; keep all files in: " + [IO.Directory]::GetParent($Prev).FullName, $_.Exception)
        $fatal.Data['KeepRecovery'] = $true
        throw $fatal
      }
      throw $cause
    }
  }
  $guards = [Collections.Generic.List[IDisposable]]::new()
  $mutex = $null
  $held = $false
  $exitCode = 0
  try {
    if (-not $BackupDir) {
      if ($Action -eq 'restore') { throw 'Specify restore -BackupDir <snapshot directory>.' }
      $BackupDir = Join-Path $Base ('backups' + (Get-Date -Format 'yyyyMMdd-HHmmssfff'))
    }
    $Base = [IO.DirectoryInfo]::new($Base).FullName.TrimEnd('\')
    $BackupDir = [IO.DirectoryInfo]::new([IO.Path]::GetFullPath($BackupDir)).FullName.TrimEnd('\')
    if (-not [IO.Path]::GetFileName($Base) -or -not [IO.Path]::GetFileName($BackupDir)) {
      throw 'A drive root is not a portable installation or snapshot directory.'
    }
    $data = Join-Path $Base 'data'
    if ((Is-Within $BackupDir $data) -or (Is-Within $Base $BackupDir) -or
        (Is-Within $BackupDir (Join-Path $Base 'config'))) {
      throw 'The snapshot directory overlaps the installation or its data.'
    }
    Assert-NoLinks $BackupDir
    Assert-NoLinks $data
    $portableMarker = Join-Path $Base '.portable'
    Assert-NoLinks $portableMarker
    if (-not [IO.File]::Exists($exe) -or -not [IO.File]::Exists($portableMarker)) {
      throw 'Target must be a DonutOS portable installation (.portable marker and DonutOS.exe).'
    }
    $mutexKey = Snapshot-Hash ([IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes($Base.ToUpperInvariant())))
    $mutex = [Threading.Mutex]::new($false, ('Local\DonutOS-snapshot-' + $mutexKey))
    try { $held = $mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $held = $true; throw 'An earlier snapshot operation was interrupted. Inspect retained data first.' }
    if (-not $held) { throw 'Another snapshot operation is in progress.' }
    Protect-PortableImages $Base $guards
    foreach ($candidate in ([IO.DirectoryInfo]$Base).EnumerateDirectories('.donut-snapshot-*')) {
      if ([IO.File]::Exists((Join-Path $candidate.FullName 'restore-in-progress'))) {
        throw ("A previous restore was interrupted. Inspect recovery data first: " + $candidate.FullName)
      }
    }
    $counts = @{Files=[long]0;Bytes=[long]0;Entries=[Collections.Generic.List[string]]::new()}
    $name = '.donut-snapshot-' + [guid]::NewGuid().ToString('N')
    if ($Action -eq 'backup') {
      if (-not [IO.Directory]::Exists($data)) { throw 'The installation data directory is missing.' }
      if (Test-Path -LiteralPath $BackupDir) { throw 'Snapshot destination already exists; choose a fresh directory.' }
      $parent = [IO.Directory]::GetParent($BackupDir).FullName
      $stage = Join-Path $parent $name
      if (Test-Path -LiteralPath $stage) { throw 'Temporary directory collision.' }
      [void][IO.Directory]::CreateDirectory($stage)
      try {
        Copy-SnapshotTree $data (Join-Path $stage 'data') $counts ''
        $hash = Tree-Digest $counts
        $meta = @{Format='DonutOS-data-v1';Files=$counts.Files;Bytes=$counts.Bytes;SHA256=$hash} | ConvertTo-Json -Compress
        [IO.File]::WriteAllText((Join-Path $stage 'snapshot.json'), $meta)
        [IO.Directory]::Move($stage, $BackupDir)
      } catch {
        # Only our unique staging directory, never a pre-existing snapshot.
        if ([IO.Directory]::Exists($stage) -and [IO.Directory]::GetParent($stage).FullName -eq $parent -and
            [IO.Path]::GetFileName($stage) -eq $name) {
          Assert-NoLinks $stage
          Remove-Item -LiteralPath $stage -Recurse -Force
        }
        throw
      }
      "BACKUP_OK -> $BackupDir"
    } else {
      $src = Join-Path $BackupDir 'data'
      $metaPath = Join-Path $BackupDir 'snapshot.json'
      foreach ($path in @($src, $metaPath)) { Assert-NoLinks $path }
      if (-not [IO.Directory]::Exists($src)) { throw 'Snapshot does not have a data directory.' }
      $meta = $null
      if ([IO.File]::Exists($metaPath)) {
        $meta = [IO.File]::ReadAllText($metaPath) | ConvertFrom-Json
        if ($meta.Format -ne 'DonutOS-data-v1' -or $null -eq $meta.Files -or $null -eq $meta.Bytes -or
            [string]$meta.SHA256 -cnotmatch '^[a-f0-9]{64}$') {
          throw 'Invalid snapshot description; current data was not changed.'
        }
      } elseif (-not $AllowLegacySnapshot) {
        throw 'Legacy snapshot has no completion record. Verify it first, then use -AllowLegacySnapshot.'
      }
      $stage = Join-Path $Base $name
      if (Test-Path -LiteralPath $stage) { throw 'Temporary directory collision.' }
      $next = Join-Path $stage 'new-data'
      $prev = Join-Path $stage 'previous-data'
      $engines = Join-Path $data 'binaries'
      if ([IO.File]::Exists($engines)) { throw 'Installed engines path is not a directory.' }
      $oldMoved = $false
      try {
        Copy-SnapshotTree $src $next $counts ''
        $hash = Tree-Digest $counts
        if ($meta -and ($counts.Files -ne [long]$meta.Files -or $counts.Bytes -ne [long]$meta.Bytes -or $meta.SHA256 -cne $hash)) {
          throw 'Incomplete or changed snapshot. Current data was not changed.'
        }
        $marker = Join-Path $stage 'restore-in-progress'
        [IO.File]::WriteAllText($marker, 'Do not open this portable installation until recovery completes.')
        $oldMoved = Install-SnapshotData $data $next $prev
        [IO.File]::Delete($marker)
        [IO.Directory]::Delete($next, $false)
      } catch {
        $cause = $_
        if ($cause.Exception.Data['KeepRecovery'] -or [IO.Directory]::Exists($prev)) { throw }
        if ([IO.Directory]::Exists($stage) -and [IO.Directory]::GetParent($stage).FullName -eq $Base -and
            [IO.Path]::GetFileName($stage) -eq $name) {
          Assert-NoLinks $stage
          Remove-Item -LiteralPath $stage -Recurse -Force
        }
        throw $cause
      }
      "RESTORE_OK from $BackupDir"
      if ($oldMoved) { "Previous data retained at $stage" }
      elseif ([IO.Directory]::Exists($stage)) { [IO.Directory]::Delete($stage, $false) }
    }
  } catch {
    [Console]::Error.WriteLine("ERROR: " + $_.Exception.Message)
    $exitCode = 1
  } finally {
    foreach ($handle in $guards) { $handle.Dispose() }
    if ($held) { $mutex.ReleaseMutex() }
    if ($mutex) { $mutex.Dispose() }
  }
  exit $exitCode
}

$token   = if (Test-Path $tokenFile) { (Get-Content $tokenFile -Raw).Trim() } else { $null }
$port    = $null
if (Test-Path $settingsF) { $port = (Get-Content $settingsF -Raw | ConvertFrom-Json).api_port }
if (-not $port) { $port = 10109 }

function Get-Procs {
  # Query by process NAME with a WMI-side filter, then confirm the exe lives
  # under $Base. Enumerating all of Win32_Process and filtering client-side
  # proved flaky on this host: it intermittently returns nothing for a live,
  # healthy instance (observed both 3 s and 2 min after spawn), which makes
  # 'stop' report "not running" while the app keeps serving. The name-filtered
  # query has not reproduced that miss.
  for ($i = 0; $i -lt 3; $i++) {
    $found = @(Get-CimInstance Win32_Process -Filter "Name='DonutOS.exe' OR Name='donut-proxy.exe' OR Name='xray.exe'" |
      Where-Object { $_.ExecutablePath -like "$Base*" } |
      ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue })
    if ($found.Count) { return $found }
    Start-Sleep -Seconds 2
  }
  return @()
}
function Api([string]$Path) {
  if (-not $token) { return $null }
  Invoke-RestMethod -Uri "http://127.0.0.1:$port$Path" -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 5
}
function Wait-Port([int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (Api '/v1/health') { return $true }
    Start-Sleep -Milliseconds 700
  }
  return $false
}

switch ($Action) {
  'status' {
    $p = @(Get-Procs)
    "processes : $($p.Count)$(if ($p.Count) { ' (pid ' + ($p.Id -join ',') + ')' })"
    $h = Api '/v1/health'
    if ($h) { "api       : http://127.0.0.1:$port OK  v$($h.version) build=$($h.build) profiles=$($h.profiles_total)" }
    else    { "api       : http://127.0.0.1:$port NOT responding" }
  }
  'start' {
    if (@(Get-Procs).Count) { "already running"; break }
    if (-not (Test-Path $exe)) { "ERROR: $exe not found"; break }
    $env:DONUT_AUTOMATION_TOKEN = $token
    # Optional config/sync.env (KEY=VALUE lines): self-hosted sync provisioning
    # for fleet installs. The app adopts DONUT_SYNC_URL + DONUT_SYNC_TOKEN once,
    # on a store that has neither; never printed anywhere.
    $syncEnv = Join-Path $Base 'config\sync.env'
    if (Test-Path $syncEnv) {
      Get-Content $syncEnv | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith('#') -and $line -match '^([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
          Set-Item -Path ('Env:' + $Matches[1]) -Value $Matches[2]
        }
      }
    }
    $proc = Start-Process -FilePath $exe -WorkingDirectory $Base -PassThru
    # Started on purpose: the ctl-stop marker is now stale and would keep the
    # watchdog (on-demand mode) from ever treating a later death as a crash.
    Remove-Item (Join-Path $Base 'logs\ctl-stop.flag') -Force -ErrorAction SilentlyContinue
    if (Wait-Port 60) {
      # Guard against the single-instance race: a just-killed sibling may
      # still answer health while the spawned child self-exits silently.
      Start-Sleep 2
      $proc.Refresh()
      $alive = ($proc -and -not $proc.HasExited)
      $n = @(Get-Procs).Count
      if ($alive -and $n -eq 1) { $h = Api '/v1/health'; "STARTED  http://127.0.0.1:$port  v$($h.version) build=$($h.build) (pid $($proc.Id))" }
      else { "FAILED: spawned child not healthy (alive=$alive procs=$n) - single-instance race or early exit"; break }
    }
    else { "WARN: process started but /v1/health not ready in 60s (first-run engine download can take minutes)" }
  }
  'stop' {
    $p = @(Get-Procs)
    if (-not $p.Count) { "not running"; break }
    # Intentional-stop marker for donut-watchdog.ps1 (on-demand mode): written
    # BEFORE the kill so a crash mid-stop still leaves the marker. Cleared by
    # 'start'. Without it the watchdog resurrects an instance the operator
    # just stopped on purpose.
    New-Item -ItemType Directory -Force -Path (Join-Path $Base 'logs') | Out-Null
    Set-Content -Path (Join-Path $Base 'logs\ctl-stop.flag') -Value (Get-Date -Format 's') -Encoding ASCII
    $p | Stop-Process -Force
    # Wait until the processes are really gone AND the port is released,
    # so a dying instance cannot answer the next start's health probe.
    $deadline = (Get-Date).AddSeconds(20)
    while ((Get-Date) -lt $deadline -and @(Get-Procs).Count) { Start-Sleep -Milliseconds 300 }
    $deadline = (Get-Date).AddSeconds(10)
    while ((Get-Date) -lt $deadline) {
      $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
      if (-not $conn) { break }
      Start-Sleep -Milliseconds 300
    }
    $left = @(Get-Procs).Count
    $warn = if ($left) { " WARN: $left still alive" } else { '' }
    "STOPPED $($p.Count) process(es)$warn"
  }
  'restart' {
    # Re-invoking $PSCommandPath in-process proved silent under -File on this host;
    # use an explicit child powershell so stop/start run their full logic.
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$PSCommandPath" stop -Base $Base
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$PSCommandPath" start -Base $Base
  }
  'token' {
    if ($token) { "port: $port`ntoken: $token`nheader: Authorization: Bearer $token" }
    else { "no token file at $tokenFile" }
  }
  'doctor' {
    "exe       : $(if (Test-Path $exe) { 'OK ' + $exe } else { 'MISSING ' + $exe })"
    "portable  : $(if (Test-Path (Join-Path $Base '.portable')) { 'OK (.portable present)' } else { 'MISSING .portable' })"
    "settings  : $(if (Test-Path $settingsF) { 'OK port=' + $port } else { 'MISSING (defaults: api off!)' })"
    "token     : $(if ($token) { 'OK len=' + $token.Length } else { 'MISSING' })"
    "proxy     : $(if (Test-Path (Join-Path $Base 'donut-proxy.exe')) { 'OK' } else { 'missing' })"
    $conn = Get-NetTCPConnection -LocalPort $port -State Listen
    "port      : $(if ($conn) { 'LISTENING (pid ' + (($conn.OwningProcess | Select-Object -Unique) -join ',') + ')' } else { 'free' })"
    $h = Api '/v1/health'
    "health    : $(if ($h) { 'OK v' + $h.version + ' build=' + $h.build } else { 'FAIL' })"
    $d = Get-PSDrive C
    "disk C    : $([math]::Round($d.Free/1GB,1)) GB free"
  }
  default { "unknown action: $Action (status|start|stop|restart|token|doctor|backup|restore)" }
}
