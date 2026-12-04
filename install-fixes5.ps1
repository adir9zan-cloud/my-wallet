# install-fixes5.ps1 - fifth review: tests never read your live data (history/, expiries.json), 2028 NYSE calendar.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$checks = @(
  @{ f = "snapshot.mjs";   p = "historyDir = HISTORY" },
  @{ f = "learn.test.mjs"; p = "never the real history/" },
  @{ f = "v3.test.mjs";    p = "tests never read the real expiries.json" },
  @{ f = "schedule.mjs";   p = "2028-11-23" },
  @{ f = "expiries.json";  p = "Backup holiday list" }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Review 5: tests isolated from live data, 2028 NYSE calendar"
git pull -q --rebase
git push
Write-Host "`nUploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 8
