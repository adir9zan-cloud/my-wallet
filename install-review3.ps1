# install-review3.ps1 - third full review: shadow trades fill like real orders, young stocks skipped quietly,
# no screener request when nothing can be bought, unreadable AI answers reported as AI (not Yahoo) problems.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
$checks = @(
  @{ f = "shadow.mjs";     p = 'export function fillAt' },
  @{ f = "day.mjs";        p = 'less than a year of price history' },
  @{ f = "day.mjs";        p = 'AI answer unreadable' },
  @{ f = "issues.mjs";     p = 'AI answers unreadable' },
  @{ f = "snapshot.mjs";   p = 'shadow (simulated)' },
  @{ f = "learn.test.mjs"; p = 'review 4: a shadow trade fills like a real order' },
  @{ f = (Join-Path $app "index.html"); p = 'would not have filled' },
  @{ f = (Join-Path $app "sw.js");      p = 'wallet-v23' }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add shadow.mjs day.mjs issues.mjs snapshot.mjs learn.test.mjs install-review3.ps1
git commit -q -m "Review 3: realistic shadow fills, young stocks skipped quietly, fewer screener calls, AI vs Yahoo errors"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Wallet upload failed (network?). Run again: git push" -ForegroundColor Yellow; return }
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 8
Set-Location $app
git add index.html sw.js
git commit -q -m "Shadow trade that would not have filled"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "App upload failed (network?). Run: git -C ..\wallet-app push" -ForegroundColor Yellow; return }
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
