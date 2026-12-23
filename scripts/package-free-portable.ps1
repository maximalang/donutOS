[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)] [string] $SourceDirectory,
    [Parameter(Mandatory = $true)] [string] $OutputDirectory
)
$ErrorActionPreference = 'Stop'
$src = (Resolve-Path -LiteralPath $SourceDirectory).Path
$out = (Resolve-Path -LiteralPath $OutputDirectory).Path
$dst = Join-Path $out 'DonutOS-portable'
$archive = Join-Path $out 'DonutOS-portable-x64.zip'
if ((Test-Path -LiteralPath $dst) -or (Test-Path -LiteralPath $archive)) {
    throw 'Portable packaging requires a new staging directory and archive.'
}

function Test-LocalCredentialName([string] $Name) {
    $leaf = ($Name -split '[/\\]')[-1]
    return $leaf.TrimEnd([char[]]' .') -ieq 'automation-token.txt'
}

# Only examine names. The installation owns its local credentials; CI never
# creates, reads or distributes them, even if a stale build resource has one.
$resources = Join-Path $src 'resources'
if (Test-Path -LiteralPath $resources) {
    foreach ($entry in Get-ChildItem -LiteralPath $resources -Recurse -Force -File) {
        if (Test-LocalCredentialName $entry.Name) { throw 'Local credential present in build inputs.' }
    }
}

New-Item -ItemType Directory -Path $dst | Out-Null
Copy-Item -LiteralPath (Join-Path $src 'donutbrowser.exe') -Destination (Join-Path $dst 'DonutOS.exe')
foreach ($optional in @('donut-proxy.exe', 'xray.exe')) {
    $item = Join-Path $src $optional
    if (Test-Path -LiteralPath $item -PathType Leaf) { Copy-Item -LiteralPath $item -Destination $dst }
}
if (Test-Path -LiteralPath $resources) {
    Copy-Item -LiteralPath $resources -Destination $dst -Recurse
}
New-Item -ItemType File -Path (Join-Path $dst '.portable') | Out-Null
Compress-Archive -LiteralPath $dst -DestinationPath $archive

# Verify the actual central directory before upload, without opening any entry.
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($archive)
try {
    foreach ($entry in $zip.Entries) {
        if (Test-LocalCredentialName $entry.FullName) { throw 'Local credential present in archive metadata.' }
    }
} finally {
    $zip.Dispose()
}
