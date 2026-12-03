# install-watch.ps1 - safety alerts: Telegram message when a run fails, missed-run watchdog, key expiry warnings,
# and a clear message in the app when its GitHub token expires.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
if (Test-Path daily.yml) { Move-Item -Force daily.yml .github\workflows\daily.yml }
if (Test-Path listener.yml) { Move-Item -Force listener.yml .github\workflows\listener.yml }
$checks = @(
  @{ f = "watchdog.mjs";                   p = "export function overdueSlots" },
  @{ f = "expiries.json";                  p = "cron-job.org GitHub token" },
  @{ f = "listener.mjs";                   p = "at most one reminder an hour" },
  @{ f = "day.mjs";                        p = "expiryWarnings(" },
  @{ f = "agent.mjs";                      p = "Keys:" },
  @{ f = "learn.test.mjs";                 p = "watchdog: a slot 25+" },
  @{ f = ".github\workflows\daily.yml";    p = "if: failure()" },
  @{ f = ".github\workflows\listener.yml"; p = "if: failure()" }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Safety alerts: failed runs, missed runs, key expiry"
git pull -q --rebase
git push
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 12
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
if (-not (Select-String -Path (Join-Path $app "index.html") -Pattern "tokenProblem" -SimpleMatch -Quiet)) { Write-Host "wallet-app\index.html is not the new version - tell Claude." -ForegroundColor Red; return }
Set-Location $app
git add -A
git commit -q -m "Clear message when the GitHub token expires; data still shown"
git pull -q --rebase
git push
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
