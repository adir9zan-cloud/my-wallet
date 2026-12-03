# install-learning2.ps1 - learning v2: nothing ever deleted (history folder), full detail of every decision,
# agent pairs and market-condition weights, every agent call graded by the price afterwards, app Learning section.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
if (Test-Path daily.yml) { Move-Item -Force daily.yml .github\workflows\daily.yml }
$checks = @(
  @{ f = "learn.mjs";                   p = "export function weightFor" },
  @{ f = "agents.mjs";                  p = "every agent's answer, kept for the journal" },
  @{ f = "journal.mjs";                 p = "export function logRun" },
  @{ f = "day.mjs";                     p = "agent votes graded" },
  @{ f = "agent.mjs";                   p = "every run is kept" },
  @{ f = "learn.test.mjs";              p = "v2: nothing is deleted" },
  @{ f = ".github\workflows\daily.yml"; p = "git add history" }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Learning v2: permanent history, full decision detail, agent pairs, market-condition weights, graded agent calls"
git pull -q --rebase
git push
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 12

$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
if (-not (Select-String -Path (Join-Path $app "index.html") -Pattern "Agent calls graded" -SimpleMatch -Quiet)) { Write-Host "wallet-app\index.html is not the new version - tell Claude." -ForegroundColor Red; return }
Set-Location $app
git add -A
git commit -q -m "Learning section: graded agent calls, agent pairs, market-condition weights"
git pull -q --rebase
git push
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
