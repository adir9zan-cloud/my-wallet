# install-live.ps1 - live value of open positions (saved by every scan) and the "Today" card in the app.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
# the app files arrive here first; move them into the wallet-app folder
foreach ($f in @("index.html", "sw.js")) { if (Test-Path $f) { Move-Item -Force $f (Join-Path $app $f) } }
$checks = @(
  @{ f = "wallet.mjs";     p = "export function markPositions" },
  @{ f = "day.mjs";        p = "function markAndCheck" },
  @{ f = "snapshot.mjs";   p = "import { equity, openPnl }" },
  @{ f = "learn.test.mjs"; p = "live value: a missing price keeps the last saved one" },
  @{ f = (Join-Path $app "index.html"); p = "function todayCard" },
  @{ f = (Join-Path $app "sw.js");      p = "wallet-v17" }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Live value of open positions saved every scan; Today numbers for the app"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Wallet upload failed (network?). Run again: git push" -ForegroundColor Yellow }
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 8
Set-Location $app
git add -A
git commit -q -m "Live position values, open P&L in dollars and R, Today card"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "App upload failed (network?). Run: git -C ..\wallet-app push" -ForegroundColor Yellow }
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
