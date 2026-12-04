# install-earnings.ps1 - no new position in a stock that reports before the next open (dates from Yahoo's quote,
# which every scan already downloads). Already reported today is fine. Same rule for the market-wide premarket picks.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$checks = @(
  @{ f = "earnings.mjs";   p = 'export function earningsSoon' },
  @{ f = "data.mjs";       p = 'earnTs: q.earningsTimestamp' },
  @{ f = "day.mjs";        p = 'Earnings soon, skipped' },
  @{ f = "wallet.mjs";     p = 'used only when Yahoo gave no report date' },
  @{ f = "global.mjs";     p = 'earningsSkipped: skipped' },
  @{ f = "agent.mjs";      p = 'Earnings soon, not picked' },
  @{ f = "learn.test.mjs"; p = 'earnings: real Yahoo answers from this morning' }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Avoid earnings: no new position before a report (Yahoo dates, no extra requests); market-wide picks too"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Upload failed (network?). Run again: git push" -ForegroundColor Yellow }
Write-Host "`nUploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 10
