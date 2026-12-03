# install-fixes3.ps1 - third review (end-to-end run): unique journal ids, best/worst price on stop-outs, equity % from the starting cash.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$checks = @(
  @{ f = "journal.mjs";    p = "ids must be unique" },
  @{ f = "day.mjs";        p = "const startCash" },
  @{ f = "agent.mjs";      p = "RULES.startingCash - 1" },
  @{ f = "learn.test.mjs"; p = "review 3:" }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Review 3: unique journal ids, best/worst price kept on stop-outs, equity % from starting cash"
git pull -q --rebase
git push
Write-Host "`nUploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 8
