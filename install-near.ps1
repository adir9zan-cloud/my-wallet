# install-near.ps1 - near misses: the ideas rejected closest to passing, graded at the close (information only).
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
$checks = @(
  @{ f = "nearmiss.mjs";   p = 'export function gradeNearMisses' },
  @{ f = "day.mjs";        p = 'function nearFromDecision' },
  @{ f = "snapshot.mjs";   p = '## Near misses' },
  @{ f = "learn.test.mjs"; p = 'near misses: stop is checked first in a bar' },
  @{ f = (Join-Path $app "index.html"); p = 'function nearCard' },
  @{ f = (Join-Path $app "sw.js");      p = 'wallet-v19' }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Near misses: closest rejects saved each scan, graded at the close (information only)"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Wallet upload failed (network?). Run again: git push" -ForegroundColor Yellow }
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 8
Set-Location $app
git add -A
git commit -q -m "Near misses card: today's near misses and the running summary"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "App upload failed (network?). Run: git -C ..\wallet-app push" -ForegroundColor Yellow }
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
