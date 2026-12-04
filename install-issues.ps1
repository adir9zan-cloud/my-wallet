# install-issues.ps1 - problem notifications: Yahoo data, Claude limit/errors, morning pick, exits not checked,
# Telegram down (told in the app), app notifications down (told in Telegram), keys expiring; app health banner.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$checks = @(
  @{ f = "issues.mjs";     p = "export function detectIssues" },
  @{ f = "push.mjs";       p = "errors.push(" },
  @{ f = "agent.mjs";      p = "dueIssues(state" },
  @{ f = "learn.test.mjs"; p = "issues: each kind of problem" }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Problem notifications on both channels, at most once every 3 hours per kind"
git pull -q --rebase
git push
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 8
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
if (-not (Select-String -Path (Join-Path $app "index.html") -Pattern "function healthCard" -SimpleMatch -Quiet)) { Write-Host "wallet-app\index.html is not the new version - tell Claude." -ForegroundColor Red; return }
Set-Location $app
git add -A
git commit -q -m "Health banner: failed runs, silence during market hours; app errors shown"
git pull -q --rebase
git push
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
