# install-fixes2.ps1 - second code review: approval timing (sent time + tap time) and long Telegram messages split, not cut.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$checks = @(
  @{ f = "day.mjs";        p = "EXPIRE_GRACE_SEC" },
  @{ f = "wallet.mjs";     p = "tapSec" },
  @{ f = "listener.mjs";   p = "the first tap counts" },
  @{ f = "agent.mjs";      p = "const clock = ()" },
  @{ f = "telegram.mjs";   p = "export function splitText" },
  @{ f = "learn.test.mjs"; p = "review 2:" }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Review 2: approval window from send time, tap time counts, long Telegram messages split"
git pull -q --rebase
git push
Write-Host "`nUploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 10
