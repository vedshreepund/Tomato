$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)
function Invoke-TomatoCommand {
    param([string]$Executable, [string[]]$Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable failed with exit code $LASTEXITCODE" }
}
if (!(Test-Path .env)) {
    $secret = node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
    if (!$secret) { throw "Node.js required" }
    (Get-Content .env.example) -replace '^JWT_SECRET=.*$',"JWT_SECRET=$secret" | Set-Content -Encoding ascii .env
}
if (!(Select-String -Quiet -Path .env -Pattern '^NODE_ENV=evaluation$')) { throw 'Use an isolated evaluation directory' }
$env:COMPOSE_PROJECT_NAME='tomato-verification'
$env:API_BASE='http://localhost:3000'
$env:PAYMENT_WEBHOOK_SECRET='whsec_aiopen_r2_test'
Invoke-TomatoCommand npm.cmd @('ci')
Invoke-TomatoCommand docker @('compose','up','-d','--build','--scale','api=2','--scale','worker=2','--scale','notifier=2')
$ready=$false
for ($i=0;$i -lt 60;$i++) {
    try { $ready=(Invoke-RestMethod "$env:API_BASE/ready" -TimeoutSec 4).status -eq 'ready' } catch {}
    if ($ready) { break }
    Start-Sleep -Seconds 2
}
if (!$ready) { throw 'Stack did not become ready' }
$env:RUN_INTEGRATION='1'
try { Invoke-TomatoCommand npm.cmd @('test') } finally { Remove-Item Env:RUN_INTEGRATION }
$env:SIM_RIDERS='100'
$env:SIM_ORDERS='300'
$env:SIM_SECONDS='120'
Invoke-TomatoCommand npm.cmd @('run','simulate')
Invoke-TomatoCommand docker @('compose','exec','-T','--index','1','api','node','dist/scripts/audit.js')
