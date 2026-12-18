# install-shorts.ps1 - short selling (owner's spec, 18 Dec): side everywhere, short math, gate (S&P only, Rule 201, max 3 shorts),
# trend decides the side, market view by side, mirrored agents, learning per side, app changes;
# risk 1.5%, daily loss 5%, position cap 30%, shorts on. Also: no new position when the snapshot failed (report date unknown).
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
$code = @("agent.mjs","agents.mjs","chat.mjs","data.mjs","day.mjs","journal.mjs","learn.mjs","nearmiss.mjs","perf.mjs","replay.mjs","rules.mjs","settings.mjs","shadow.mjs","snapshot.mjs","tuning.mjs","universe.mjs","wallet.mjs","SYSTEM.md",
          "chat.test.mjs","gate30.test.mjs","learn.test.mjs","system.test.mjs","upgrades2.test.mjs","v3.test.mjs","short.test.mjs","install-shorts.ps1")
$checks = @(
  @{ f = "wallet.mjs";       p = 'export const posValue' },
  @{ f = "rules.mjs";        p = 'shorts: { maxOpen: 3, ssrPct: 10 }' },
  @{ f = "rules.mjs";        p = 'maxPositionPct: 30' },
  @{ f = "day.mjs";          p = 'report date unknown (no quote this scan)' },
  @{ f = "agents.mjs";       p = 'export const SHORT_METHODS' },
  @{ f = "learn.mjs";        p = 'function agentSide' },
  @{ f = "tuning.mjs";       p = 'export function offSidesOf' },
  @{ f = "settings.mjs";     p = 'loss: [1, 2, 3, 5]' },
  @{ f = "short.test.mjs";   p = 'when the snapshot fails, no new position' },
  @{ f = "SYSTEM.md";        p = 'Changed on 18 December 2026: short selling' },
  @{ f = (Join-Path $app "index.html"); p = 'window.setShorts' },
  @{ f = (Join-Path $app "sw.js");      p = 'wallet-v28' }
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
git add $code
git commit -q -m "Short selling: side everywhere, short math and gate, trend decides the side, mirrored agents, learning per side; 30% cap; no entries without a snapshot"
git pull -q --rebase
if ($LASTEXITCODE -ne 0) { Write-Host "Could not get the latest data from GitHub. Run again." -ForegroundColor Yellow; exit 1 }
# your settings: risk 1.5%, daily loss 5%, short trades on (Auto-trade and trades per day stay as they are)
$s = Get-Content settings.json -Raw | ConvertFrom-Json
$s | Add-Member -NotePropertyName risk -NotePropertyValue 1.5 -Force
$s | Add-Member -NotePropertyName loss -NotePropertyValue 5 -Force
$s | Add-Member -NotePropertyName shorts -NotePropertyValue $true -Force
$s | Add-Member -NotePropertyName updated -NotePropertyValue ((Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")) -Force
$s | Add-Member -NotePropertyName why -NotePropertyValue "set by the owner: risk 1.5%, daily loss 5%, cap 30%" -Force
($s | ConvertTo-Json) | Set-Content settings.json -Encoding ascii
node -e "const s=require('./settings.json'); if (s.risk!==1.5||s.loss!==5||s.shorts!==true) process.exit(1); console.log('settings.json: auto '+s.auto+', risk '+s.risk+'%, loss '+s.loss+'%, trades '+s.trades+', shorts '+s.shorts)"
if ($LASTEXITCODE -ne 0) { Write-Host "settings.json was not written correctly - settings not uploaded. Tell Claude." -ForegroundColor Red; git checkout -- settings.json; exit 1 }
git add settings.json
git commit -q -m "Settings: risk 1.5%, daily loss 5%, short trades on (owner)"
git push
if ($LASTEXITCODE -ne 0) { git pull -q --rebase; git push }
if ($LASTEXITCODE -ne 0) { Write-Host "Wallet upload failed (network?). Run again: git push" -ForegroundColor Yellow; exit 1 }
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git log --oneline -2
Set-Location $app
git add index.html sw.js
git commit -q -m "Short trades: badges, direction-aware values, SHORT/LONG votes, stats by side, Shorts switch, risk 1.5%, loss 5%, 30% cap"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "App upload failed (network?). Run: git -C ..\wallet-app push" -ForegroundColor Yellow; exit 1 }
Write-Host "`nApp uploaded:" -ForegroundColor Green
git log --oneline -1
Write-Host "`nOne thing left for you: replace .github\workflows\daily.yml with the daily.yml Claude sent in the chat, then commit and push it. The app Shorts switch needs it." -ForegroundColor Cyan
