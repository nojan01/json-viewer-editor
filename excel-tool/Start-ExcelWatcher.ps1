# MVMS Excel Watcher
# Ueberwacht den Ordner auf neue JSON-Dateien und fuehrt automatisch Update-Excel.ps1 aus

param(
    [string]$WatchFolder = $PSScriptRoot,
    [string]$TargetWorkbook,
    [string]$TargetSheet
)

# Pfade
$scriptPath = Join-Path $PSScriptRoot "Update-Excel.ps1"
$processedFolder = Join-Path $WatchFolder "verarbeitet"

# Ordner fuer verarbeitete Dateien erstellen
if (-not (Test-Path $processedFolder)) {
    New-Item -ItemType Directory -Path $processedFolder -Force | Out-Null
}

# Pruefe ob Update-Excel.ps1 existiert
if (-not (Test-Path $scriptPath)) {
    Write-Host "FEHLER: Update-Excel.ps1 nicht gefunden in $WatchFolder" -ForegroundColor Red
    Read-Host "Druecken Sie Enter zum Beenden"
    exit 1
}

# ImportExcel Modul pruefen
if (-not (Get-Module -ListAvailable -Name ImportExcel)) {
    Write-Host "ImportExcel Modul wird installiert..." -ForegroundColor Yellow
    Install-Module ImportExcel -Scope CurrentUser -Force
}

Write-Host ""
Write-Host "MVMS Excel Watcher gestartet" -ForegroundColor Cyan
Write-Host "============================" -ForegroundColor Cyan
Write-Host ""
Write-Host "Ueberwache: $WatchFolder" -ForegroundColor Yellow
Write-Host ""
Write-Host "Warte auf *_transfer_*.json Dateien..." -ForegroundColor Gray
Write-Host "Druecken Sie Ctrl+C zum Beenden" -ForegroundColor Gray
Write-Host ""

# The operator selects the destination once per watcher session.
if (!$TargetWorkbook) { $TargetWorkbook = Read-Host "Name der freigegebenen XLSX-Datei im überwachten Ordner" }
if (!$TargetSheet) { $TargetSheet = Read-Host "Name des freigegebenen Zielblatts" }
if ([string]::IsNullOrWhiteSpace($TargetSheet) -or
    $TargetWorkbook -notmatch '^[^\\/:*?"<>|]+\.xlsx$') {
    throw "Ungültige Zielmappe oder leeres Zielblatt."
}
$targetPath = Join-Path (Get-Item -LiteralPath $WatchFolder).FullName $TargetWorkbook
# Reconcile on startup and every two seconds, including renamed and slow downloads.
# Claim complete transfers before writing. Never automatically replay uncertain writes.
$ErrorActionPreference = 'Stop'
$pending = Join-Path $processedFolder 'pending'
[IO.Directory]::CreateDirectory($pending) | Out-Null
Get-ChildItem -LiteralPath $pending -File | ForEach-Object {
    Write-Warning "Bitte vor erneutem Import den Excel-Stand pruefen: $($_.FullName)"
}
$seen = @{}
while ($true) {
    $next = @{}
    foreach ($file in Get-ChildItem -LiteralPath $WatchFolder -Filter '*_transfer_*.json' -File) {
        if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        $path = $file.FullName
        $next[$path] = "$($file.Length)-$($file.LastWriteTimeUtc.Ticks)"
        if ($seen[$path] -ne $next[$path]) { continue }
        try {
            $stream = [IO.File]::Open($path, 'Open', 'Read', 'None')
            try {
                $reader = [IO.StreamReader]::new($stream, [Text.UTF8Encoding]::new($false,$true))
                $json = ConvertFrom-Json -InputObject $reader.ReadToEnd()
            } finally { $stream.Dispose() }
            if ($json.excelFile -ne $TargetWorkbook -or $json.sheetName -ne $TargetSheet) { continue }
            $target = Get-Item -LiteralPath $targetPath
            if ($target.PSIsContainer -or ($target.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw "Die Zielmappe muss eine regulaere XLSX-Datei sein."
            }
            $name = [guid]::NewGuid().ToString('N') + '_' + $file.Name
            $claim = Join-Path $pending $name
            [IO.File]::Move($path, $claim)
            & $scriptPath -JsonFile $claim -ExcelFile $targetPath -SheetName $TargetSheet
            if (!$?) { throw "Uebertragung fehlgeschlagen: $claim" }
            [IO.File]::Move($claim, (Join-Path $processedFolder $name))
        } catch { Write-Warning "Transfer $path - $_" }
    }
    $seen = $next
    Start-Sleep -Seconds 2
}
