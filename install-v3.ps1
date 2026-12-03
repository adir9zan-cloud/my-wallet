# install-v3.ps1 - 20 scans on New York time, hot movers, Auto-trade switch with Telegram approvals,
# risk settings in the app, AI-limit protection. Runs the tests before uploading anything.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
function Step($t) { Write-Host "`n=== $t ===" -ForegroundColor Cyan }

Step "Getting the latest wallet from the cloud"
git stash -q 2>$null
git pull -q --rebase
git stash pop -q 2>$null

Step "Placing the workflow files"
New-Item -ItemType Directory -Force .github\workflows | Out-Null
foreach ($f in "daily.yml", "listener.yml") { if (Test-Path ".\$f") { Move-Item -Force ".\$f" ".github\workflows\$f" } }

Step "Running all tests (69)"
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing was uploaded. Send Claude the output of: node --test" -ForegroundColor Red; return }

Step "Uploading my-wallet"
git add -A
git commit -q -m "20 NY-time scans, hot movers, Auto-trade with approvals, risk settings"
git push

Step "Updating the phone app"
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
if (Test-Path $app) { Push-Location $app; git add -A; git commit -q -m "Auto-trade switch, risk buttons, approvals"; git push; Pop-Location }

Step "Starting the Telegram listener (for Approve / Reject and /auto_off)"
gh workflow run listener.yml
Start-Sleep 30
gh run list --workflow listener.yml --limit 1
Write-Host "`nDone. Auto-trade is OFF: trades will come to Telegram with Approve / Reject buttons." -ForegroundColor Green
Write-Host "The next scan starts by itself at the next NY slot (every 10-30 minutes until 15:00 NY)."
