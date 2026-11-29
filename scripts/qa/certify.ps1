param([int]$TimeoutSeconds = 120)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Set-Location -LiteralPath $root
$origin = 'http://127.0.0.1:3100'
$project = 'tklsdqfuzbyyaxqezlab'
function Read-QAPassword([string]$Label) {
    $secret = Read-Host $Label -AsSecureString
    try { [System.Net.NetworkCredential]::new('', $secret).Password }
    finally { $secret.Dispose() }
}

$output = Join-Path $root ('qa/e2e-results/' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
$null = New-Item -ItemType Directory -Path $output -Force
$serverLog = Join-Path $output 'backend.log'
$serverErrors = Join-Path $output 'backend-errors.log'
$report = [ordered]@{ project = $project; startedAt = [DateTime]::UtcNow.ToString('o'); status = 'blocked'; frontend = $false; backend = $false; checks = @(); pending = @('guided-progress-ui', 'pdf-download-ui', 'offline-queue-ui') }
$server = $null
try {
    if (!(Test-Path -LiteralPath '.env.qa')) { throw 'Falta .env.qa con las claves del proyecto QA.' }
    if (Get-NetTCPConnection -LocalPort 3100 -State Listen -ErrorAction SilentlyContinue) {
        throw 'El puerto 3100 ya esta ocupado. Deten esa instancia antes de certificar.'
    }
    $node = (Get-Command node -ErrorAction Stop).Source
    $server = Start-Process -FilePath $node -ArgumentList 'scripts/qa/start-local.cjs' -WindowStyle Hidden -PassThru -RedirectStandardOutput $serverLog -RedirectStandardError $serverErrors
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $server.Refresh()
        if ($server.HasExited) { throw 'Next.js QA no inicio. Revisa los registros locales.' }
        $reply = $null
        try { $reply = Invoke-WebRequest -UseBasicParsing -Uri "$origin/login" -TimeoutSec 5 } catch {}
        if ($reply -and $reply.Headers['X-OakHaven-QA'] -eq $project) { break }
        Start-Sleep -Milliseconds 800
    } while ([DateTime]::UtcNow -lt $deadline)
    if (!$reply -or $reply.Headers['X-OakHaven-QA'] -ne $project -or
        $reply.Headers['Content-Security-Policy'] -notmatch [regex]::Escape("https://$project.supabase.co")) {
        throw 'La instancia no acredita la configuracion de frontend QA.'
    }
    $report.frontend = $true
    $env:QA_APP_URL = $origin
    $env:QA_TEST_EMAIL = 'qa-filet-owner-2026@example.com'
    $env:QA_TEST_EMAIL_B = 'qa-filet-other-2026@example.com'
    $env:QA_TEST_PASSWORD = Read-QAPassword 'Clave de la cuenta QA propietaria'
    $env:QA_TEST_PASSWORD_B = Read-QAPassword 'Clave de la segunda cuenta QA'
    if (!$env:QA_TEST_PASSWORD -or !$env:QA_TEST_PASSWORD_B) { throw 'Se requieren ambas claves QA.' }
    $report.status = 'failed'
    $oldPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $result = & $node scripts/qa/filet-e2e-multidevice-staging.mjs 2>&1
        $e2eExit = $LASTEXITCODE
    } finally { $ErrorActionPreference = $oldPreference }
    $report.checks = @($result | ForEach-Object { "$_" } | Where-Object { $_ -match '^(Filet API:|Gimnasio API:|RLS:|Supabase directo desde navegador:)' })
    $report.checks | Write-Output
    $report.backend = [bool]((Select-String -LiteralPath $serverLog -SimpleMatch "[QA backend] https://$project.supabase.co/auth") -and
        (Select-String -LiteralPath $serverLog -SimpleMatch "[QA backend] https://$project.supabase.co/rest"))
    if ($e2eExit -ne 0) { throw "El E2E QA fallo con codigo $e2eExit. Revisa la configuracion, las cuentas y Chromium." }
    if (!$report.backend) { throw 'No se observaron ambas conexiones de backend a QA.' }
    $report.status = 'api-passed'
} finally {
    Remove-Item Env:QA_TEST_PASSWORD,Env:QA_TEST_PASSWORD_B,Env:QA_TEST_EMAIL,Env:QA_TEST_EMAIL_B,Env:QA_APP_URL -ErrorAction SilentlyContinue
    if ($server) {
        $server.Refresh()
        if (!$server.HasExited) { & taskkill.exe /PID $server.Id /T /F | Out-Null }
    }
    $report.finishedAt = [DateTime]::UtcNow.ToString('o')
    $report | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $output 'report.json') -Encoding UTF8
    Write-Output ("Resultado QA: " + (Join-Path $output 'report.json'))
}
