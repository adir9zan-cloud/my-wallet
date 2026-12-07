# install-gate30.ps1 - learning applied only after 30 real closed trades (until then: suggested, not applied),
# results in R in the weekly report, risk per trade 0.75% and daily loss limit 3% (your settings), SYSTEM.md updated.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
$checks = @(
  @{ f = "learn.mjs";           p = 'startAfterTrades: 30' },
  @{ f = "day.mjs";             p = 'recordsForAgents(ctx.learning)' },
  @{ f = "agent.mjs";           p = 'apply: learnOnBefore' },
  @{ f = "tuning.mjs";          p = 'apply = true' },
  @{ f = "wallet.mjs";          p = 'rTotal:' },
  @{ f = "snapshot.mjs";        p = 'NOT STARTED: starts at 30' },
  @{ f = "gate30.test.mjs";     p = 'shadow trades never count' },
  @{ f = "learn.test.mjs";      p = 'Learning starts after 30 real trades' },
  @{ f = "upgrades2.test.mjs";  p = 'startedAt: "2026-01-01"' },
  @{ f = "SYSTEM.md";           p = 'Changed on 7 December 2026' },
  @{ f = (Join-Path $app "index.html"); p = 'Learning not started' },
  @{ f = (Join-Path $app "sw.js");      p = 'wallet-v27' }
)
foreach ($c in $checks) {
  if (-not (Test-Path $c.f)) { Write-Host "Missing: $($c.f) - nothing was uploaded." -ForegroundColor Red; exit 1 }
  if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; exit 1 }
}
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; exit 1 }
git add learn.mjs day.mjs agent.mjs tuning.mjs wallet.mjs snapshot.mjs gate30.test.mjs learn.test.mjs upgrades2.test.mjs SYSTEM.md install-gate30.ps1
git commit -q -m "Learning applied only after 30 real closed trades (suggested, not applied until then); weekly results in R"
git pull -q --rebase
if ($LASTEXITCODE -ne 0) { Write-Host "Could not get the latest data from GitHub. Run again." -ForegroundColor Yellow; exit 1 }
# your risk settings: 0.75% per trade, 3% daily loss limit (everything else in settings.json stays as it is)
$s = Get-Content settings.json -Raw | ConvertFrom-Json
$s.risk = 0.75
$s.loss = 3
$s.updated = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
$s.why = "set by the owner: risk 0.75%, daily loss 3%"
($s | ConvertTo-Json) | Set-Content settings.json -Encoding ascii
node -e "const s=require('./settings.json'); if (s.risk!==0.75||s.loss!==3) process.exit(1); console.log('settings.json: auto '+s.auto+', risk '+s.risk+'%, loss '+s.loss+'%, trades '+s.trades)"
if ($LASTEXITCODE -ne 0) { Write-Host "settings.json was not written correctly - nothing uploaded. Tell Claude." -ForegroundColor Red; git checkout -- settings.json; exit 1 }
git add settings.json
git commit -q -m "Settings: risk 0.75%, daily loss 3% (owner)"
git push
if ($LASTEXITCODE -ne 0) { git pull -q --rebase; git push }
if ($LASTEXITCODE -ne 0) { Write-Host "Wallet upload failed (network?). Run again: git push" -ForegroundColor Yellow; exit 1 }
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git log --oneline -2
Set-Location $app
git add index.html sw.js
git commit -q -m "Learning: not started until 30 real trades, suggestions shown as not applied"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "App upload failed (network?). Run: git -C ..\wallet-app push" -ForegroundColor Yellow; exit 1 }
Write-Host "`nApp uploaded:" -ForegroundColor Green
git log --oneline -1
