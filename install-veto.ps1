# install-veto.ps1 - market veto with a relative-strength exception (beats SPY by 3%+, judge needs 8, tagged "against the market"),
# stopped stocks recorded, and the app shows them. Few extra AI calls, only on AGAINST_LONG days.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
$checks = @(
  @{ f = "rules.mjs";      p = 'marketException: { on: true' },
  @{ f = "day.mjs";        p = 'Market veto, except strong stocks' },
  @{ f = "wallet.mjs";     p = 'market against, needs' },
  @{ f = "journal.mjs";    p = 'MARKET_VETO' },
  @{ f = "learn.mjs";      p = 'against the market (any source)' },
  @{ f = "learn.test.mjs"; p = 'veto: a stock beating SPY by 3%+' },
  @{ f = (Join-Path $app "index.html"); p = 'stopped: market against' },
  @{ f = (Join-Path $app "sw.js");      p = 'wallet-v21' }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add rules.mjs day.mjs wallet.mjs journal.mjs learn.mjs snapshot.mjs learn.test.mjs SYSTEM.md install-veto.ps1
git commit -q -m "Market veto: exception for stocks beating SPY by 3%+ (judge needs 8, tagged against the market); vetoed stocks recorded"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Wallet upload failed (network?). Run again: git push" -ForegroundColor Yellow; return }
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 10
Set-Location $app
git add index.html sw.js
git commit -q -m "Against-the-market tag and stats group; vetoed and below-trend stocks in Agent decisions"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "App upload failed (network?). Run: git -C ..\wallet-app push" -ForegroundColor Yellow; return }
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
