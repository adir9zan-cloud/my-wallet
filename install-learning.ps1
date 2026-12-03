# install-learning.ps1 - the self-learning system: trade journal, lessons, weighted agent votes,
# self-tuning (one change a week, 2-week trial, automatic undo), Telegram announcements, app Learning section.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
# GitHub workflow file: Windows protects .github, so it arrives in this folder and is moved here.
if (Test-Path daily.yml) { Move-Item -Force daily.yml .github\workflows\daily.yml }
$checks = @(
  @{ f = "journal.mjs";                 p = "export function recordExits" },
  @{ f = "learn.mjs";                   p = "export function runLearning" },
  @{ f = "learn.test.mjs";              p = "weighted votes" },
  @{ f = "agents.mjs";                  p = "YOUR TRACK RECORD" },
  @{ f = "day.mjs";                     p = "recordExits(J(ctx), w, beforeFlat" },
  @{ f = "agent.mjs";                   p = "undoLast" },
  @{ f = "wallet.mjs";                  p = "jid: p.jid" },
  @{ f = "data.mjs";                    p = "marginPct = 0" },
  @{ f = ".github\workflows\daily.yml"; p = "journal.json learning.json" }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Self-learning: trade journal, lessons, weighted votes, self-tuning with trial and undo"
git pull -q --rebase
git push
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 14

# The phone app (Learning section + Undo button)
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
if (-not (Select-String -Path (Join-Path $app "index.html") -Pattern "function learningCard" -SimpleMatch -Quiet)) { Write-Host "wallet-app\index.html is not the new version - tell Claude." -ForegroundColor Red; return }
Set-Location $app
git add -A
git commit -q -m "Learning section with Undo"
git pull -q --rebase
git push
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 6
Write-Host "`nDone. On the iPhone: close the app fully and open it again (the Agents tab shows Learning)." -ForegroundColor Green
