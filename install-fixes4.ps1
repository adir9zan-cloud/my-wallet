# install-fixes4.ps1 - fourth review (failure paths): damaged files never stop trading, one AI-limit event counts once,
# the daily loss limit works even if the morning run failed.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$checks = @(
  @{ f = "journal.mjs";    p = "unreadable entries are dropped" },
  @{ f = "learn.mjs";      p = "every field is checked" },
  @{ f = "ai.mjs";         p = "one limit event" },
  @{ f = "day.mjs";        p = "never today's marked value" },
  @{ f = "learn.test.mjs"; p = "review 4:" }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Review 4: tolerant loaders, one AI-limit count, daily loss limit without the morning run"
git pull -q --rebase
git push
Write-Host "`nUploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 8
