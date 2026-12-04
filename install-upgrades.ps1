# install-upgrades.ps1 - shadow trades, exit-style learning, every agent answer graded, market breadth,
# intraday market-wide hot movers. App: shadow results, exit style, agent accuracy, hot-mover marks.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
$checks = @(
  @{ f = "shadow.mjs";     p = 'export function gradeShadows' },
  @{ f = "learn.mjs";      p = 'be1R: false' },
  @{ f = "day.mjs";        p = 'market-wide hot list failed' },
  @{ f = "global.mjs";     p = 'export async function fetchIntradayMovers' },
  @{ f = "universe.mjs";   p = 'export function breadthOf' },
  @{ f = "agents.mjs";     p = 'BREADTH (all S&P 500 stocks' },
  @{ f = "learn.test.mjs"; p = 'hot movers: the screener rows are filtered' },
  @{ f = (Join-Path $app "index.html"); p = 'Every answer graded (LONG and NONE)' },
  @{ f = (Join-Path $app "sw.js");      p = 'wallet-v22' }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add shadow.mjs learn.mjs day.mjs global.mjs universe.mjs agents.mjs agent.mjs data.mjs journal.mjs wallet.mjs learn.test.mjs SYSTEM.md install-upgrades.ps1
git commit -q -m "Upgrades: shadow trades, exit-style learning, every agent answer graded, market breadth, intraday market-wide hot movers"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Wallet upload failed (network?). Run again: git push" -ForegroundColor Yellow; return }
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 15
Set-Location $app
git add index.html sw.js
git commit -q -m "Shadow results, exit style, every agent answer graded, market-wide hot mover marks"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "App upload failed (network?). Run: git -C ..\wallet-app push" -ForegroundColor Yellow; return }
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
