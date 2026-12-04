# install-trades.ps1 - one row per trade (entry, exit, time held, $ and R, why it ended) and stats by group.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
$checks = @(
  @{ f = "wallet.mjs";     p = 'exit: why === "stop" && p.stop >= p.entry' },
  @{ f = "day.mjs";        p = "which list it came from" },
  @{ f = "snapshot.mjs";   p = 'held ${x.heldMin} min' },
  @{ f = "learn.test.mjs"; p = "trade rows: a stop hit after the stop was moved" },
  @{ f = (Join-Path $app "index.html"); p = "function tradeStats" },
  @{ f = (Join-Path $app "sw.js");      p = "wallet-v18" }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Each sell records the whole trade: entry, first stop, R, time held, exit, source"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Wallet upload failed (network?). Run again: git push" -ForegroundColor Yellow }
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 8
Set-Location $app
git add -A
git commit -q -m "Trades: one row per trade, stats by group (avg win/loss R, profit factor, expectancy, drawdown)"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "App upload failed (network?). Run: git -C ..\wallet-app push" -ForegroundColor Yellow }
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
