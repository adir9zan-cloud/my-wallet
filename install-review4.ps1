# install-review4.ps1 - fourth review: the chat reads all of DATA.md (newest reports were cut), one idea per stock per day
# in replays and lessons, morning re-runs keep your requested stocks; app: bold text in the chat, veto exception shown.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
$checks = @(
  @{ f = "chat.mjs";            p = 'export const fitData' },
  @{ f = "journal.mjs";         p = 'export function onePerDay' },
  @{ f = "replay.mjs";          p = 'onePerDay(judgedIdeas' },
  @{ f = "learn.mjs";           p = 'sourceOf, onePerDay' },
  @{ f = "agent.mjs";           p = 'a second morning run on the same day' },
  @{ f = "upgrades2.test.mjs";  p = 'review 5:' },
  @{ f = (Join-Path $app "index.html"); p = 'Veto exception' },
  @{ f = (Join-Path $app "sw.js");      p = 'wallet-v26' }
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
git add chat.mjs journal.mjs replay.mjs learn.mjs agent.mjs upgrades2.test.mjs install-review4.ps1
git commit -q -m "Review 4: chat reads the newest reports, one idea per stock per day in replays/lessons, morning re-runs keep requested stocks"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Wallet upload failed (network?). Run again: git push" -ForegroundColor Yellow; exit 1 }
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 10
Set-Location $app
git add index.html sw.js
git commit -q -m "Chat shows bold text; veto exception shown in Auto-trade and risk"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "App upload failed (network?). Run: git -C ..\wallet-app push" -ForegroundColor Yellow; exit 1 }
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
