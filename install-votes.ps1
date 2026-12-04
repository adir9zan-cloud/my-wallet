# install-votes.ps1 - every agent's vote and reason on each deal: in the app (proposals, positions, trades,
# agent decisions) and a For / Against line in Telegram proposals. No extra AI or Yahoo calls.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
$checks = @(
  @{ f = "agents.mjs";     p = 'why you say LONG or NONE' },
  @{ f = "day.mjs";        p = 'export function compactVotes' },
  @{ f = "wallet.mjs";     p = 'votes: p.votes ?? null' },
  @{ f = "snapshot.mjs";   p = 'x.why).map' },
  @{ f = "learn.test.mjs"; p = 'votes: compact form and the Telegram line' },
  @{ f = (Join-Path $app "index.html"); p = 'function votesBox' },
  @{ f = (Join-Path $app "sw.js");      p = 'wallet-v20' }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add agents.mjs day.mjs wallet.mjs snapshot.mjs learn.test.mjs install-votes.ps1
git commit -q -m "Every agent's vote and reason saved with each deal; For/Against line in Telegram proposals"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Wallet upload failed (network?). Run again: git push" -ForegroundColor Yellow; return }
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 8
Set-Location $app
git add index.html sw.js
git commit -q -m "Votes: each agent's vote and reason on proposals, positions, trades and agent decisions"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "App upload failed (network?). Run: git -C ..\wallet-app push" -ForegroundColor Yellow; return }
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
