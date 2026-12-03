# install-trend.ps1 - trend filter (EMA20 + VWAP) before the agents, plus the weekend fix.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$checks = @(
  @{ f = "data.mjs";     p = "export function trendFrom" },
  @{ f = "day.mjs";      p = "below trend" },
  @{ f = "agent.mjs";    p = "trend: async" },
  @{ f = "schedule.mjs"; p = '"weekend"' }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Trend filter: price above EMA20 and VWAP before the agents"
git pull -q --rebase
git push
Write-Host "`nUploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 10
