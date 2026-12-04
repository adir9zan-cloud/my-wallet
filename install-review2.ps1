# install-review2.ps1 - second full review: approvals sized with your risk setting, proposal shares match the fill,
# Yahoo request timeout, broken price bars skipped, smaller weekly-review prompt.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$checks = @(
  @{ f = "day.mjs";        p = 'an approval runs on its own, not inside a scan' },
  @{ f = "wallet.mjs";     p = 'sized at the fill price (with slippage)' },
  @{ f = "data.mjs";       p = 'a hung request never stalls a run' },
  @{ f = "agent.mjs";      p = 'map(({ votes, ...x }) => x)' },
  @{ f = "learn.test.mjs"; p = 'review 3: an approved proposal is sized with your risk setting' }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add day.mjs wallet.mjs data.mjs agent.mjs learn.test.mjs install-review2.ps1
git commit -q -m "Review 2: approvals use your risk setting, proposal size matches the fill, Yahoo timeout, skip broken bars"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Upload failed (network?). Run again: git push" -ForegroundColor Yellow; return }
Write-Host "`nUploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 8
