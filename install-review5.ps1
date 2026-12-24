# install-review5.ps1 - fifth review: short-aware phone notifications, a short approval is cancelled if shorts were switched off,
# trend distance measured in each trade's direction (learning), skipped ideas counted in their own direction, short marks in reports;
# app: short-side answer grading in the Agents tab, "past the trend lines" wording.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
$checks = @(
  @{ f = "push.mjs";        p = 'Shorted' },
  @{ f = "wallet.mjs";      p = 'short trades were switched off, cancelled' },
  @{ f = "day.mjs";         p = 'shortsOff: ctx.settings?.shorts === false' },
  @{ f = "learn.mjs";       p = 'const trendDist' },
  @{ f = "snapshot.mjs";    p = '${e.side === "short" ? "' },
  @{ f = "short.test.mjs";  p = 'review 5:' },
  @{ f = (Join-Path $app "index.html"); p = 'callsS' },
  @{ f = (Join-Path $app "sw.js");      p = 'wallet-v29' }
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
git add push.mjs wallet.mjs day.mjs learn.mjs snapshot.mjs learn.test.mjs short.test.mjs install-review5.ps1
git commit -q -m "Review 5: short-aware notifications, short approval cancelled when shorts are off, trend distance per side in learning, skipped ideas per side"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Wallet upload failed (network?). Run again: git pull --rebase; git push" -ForegroundColor Yellow; exit 1 }
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git log --oneline -1
Set-Location $app
git add index.html sw.js
git commit -q -m "Agents tab: short-side answer grading; 'past the trend lines' wording"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "App upload failed (network?). Run: git -C ..\wallet-app push" -ForegroundColor Yellow; exit 1 }
Write-Host "`nApp uploaded:" -ForegroundColor Green
git log --oneline -1
