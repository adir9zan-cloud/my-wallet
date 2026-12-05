# install-chat.ps1 - the app chat: questions about your system, and changes only after your Yes
# (settings, stock requests, strategy ideas, code requests, app changes with an automatic test and undo).
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
$checks = @(
  @{ f = "chat.mjs";                    p = 'export async function handleConfirm' },
  @{ f = "appcheck.mjs";                p = 'export function checkAppChange' },
  @{ f = "owner.mjs";                   p = 'export function takeWatch' },
  @{ f = ".github/workflows/chat.yml";  p = 'group: chat' },
  @{ f = "chat.test.mjs";               p = 'an app change asks first' },
  @{ f = "settings.mjs";                p = 'vetoException' },
  @{ f = "agents.mjs";                  p = "THE OWNER'S IDEAS" },
  @{ f = "agent.mjs";                   p = 'Your requests added today' },
  @{ f = (Join-Path $app "index.html"); p = 'function chatView' },
  @{ f = (Join-Path $app "sw.js");      p = 'wallet-v24' }
)
foreach ($c in $checks) {
  if (-not (Test-Path $c.f)) { Write-Host "Missing: $($c.f) - nothing was uploaded." -ForegroundColor Red; exit 1 }
  if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; exit 1 }
}
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add chat.mjs appcheck.mjs owner.mjs chat.test.mjs .github/workflows/chat.yml settings.mjs day.mjs agents.mjs learn.mjs agent.mjs learn.test.mjs v3.test.mjs SYSTEM.md install-chat.ps1
git commit -q -m "App chat: answers from your data; changes only after your Yes (settings, stock requests, ideas, code requests, tested app changes with undo)"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Wallet upload failed. If it says 'workflow' scope: your PC's GitHub login cannot add workflow files - tell Claude. Otherwise run again: git push" -ForegroundColor Yellow; return }
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 16
Set-Location $app
git add index.html sw.js
git commit -q -m "Chat tab: messages, confirm cards, undo last app change"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "App upload failed (network?). Run: git -C ..\wallet-app push" -ForegroundColor Yellow; return }
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
