# install-scoreboard.ps1 - performance numbers, what-if replay (with saved prices), learning by market type.
# App: Performance and What-if cards. No extra AI calls.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
$checks = @(
  @{ f = "perf.mjs";            p = 'export function performance' },
  @{ f = "replay.mjs";          p = 'export function whatIfTable' },
  @{ f = "upgrades2.test.mjs";  p = 'market type: the judge' },
  @{ f = "learn.mjs";           p = 'minConfBy' },
  @{ f = "journal.mjs";         p = 'export const regimeOf' },
  @{ f = "day.mjs";             p = 'learned from this market type' },
  @{ f = "agent.mjs";           p = 'takenRequests' },
  @{ f = "chat.mjs";            p = 'REPLAY' },
  @{ f = (Join-Path $app "index.html"); p = 'function whatIfCard' },
  @{ f = (Join-Path $app "sw.js");      p = 'wallet-v25' }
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
git add perf.mjs replay.mjs upgrades2.test.mjs learn.mjs journal.mjs day.mjs agent.mjs snapshot.mjs chat.mjs owner.mjs learn.test.mjs SYSTEM.md install-scoreboard.ps1
git commit -q -m "Scoreboard (performance), what-if replay with saved prices, learning by market type; stock requests used once"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Wallet upload failed (network?). Run again: git push" -ForegroundColor Yellow; exit 1 }
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 15
Set-Location $app
git add index.html sw.js
git commit -q -m "Performance and What-if cards, market-type bar"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "App upload failed (network?). Run: git -C ..\wallet-app push" -ForegroundColor Yellow; exit 1 }
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
