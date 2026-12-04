# install-push.ps1 - notifications from the wallet app on your iPhone (trades, proposals, sales, alerts).
# The first time, it creates the notification key pair: the private part goes straight into a GitHub secret
# (never shown, never in the repo); only the public part is saved in push-key.json.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
if (Test-Path daily.yml) { Move-Item -Force daily.yml .github\workflows\daily.yml }
if (Test-Path listener.yml) { Move-Item -Force listener.yml .github\workflows\listener.yml }
$checks = @(
  @{ f = "push.mjs";                       p = "export async function sendPush" },
  @{ f = "agent.mjs";                      p = "notesFromRun(" },
  @{ f = "listener.mjs";                   p = "Missed run" },
  @{ f = "learn.test.mjs";                 p = "push: buys, sells" },
  @{ f = ".github\workflows\daily.yml";    p = "VAPID_PRIVATE_KEY" },
  @{ f = ".github\workflows\listener.yml"; p = "VAPID_PRIVATE_KEY" }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }

# the notification key pair (first time only)
if (-not (Test-Path push-key.json)) {
  $json = node -e "import('./push.mjs').then((m) => process.stdout.write(JSON.stringify(m.newKeys())))"
  $k = $json | ConvertFrom-Json
  if (-not $k.privateKey) { Write-Host "Could not create the notification key - tell Claude." -ForegroundColor Red; return }
  $k.privateKey | gh secret set VAPID_PRIVATE_KEY
  if ($LASTEXITCODE -ne 0) { Write-Host "Could not save the GitHub secret (is gh signed in? run: gh auth login) - nothing uploaded." -ForegroundColor Red; return }
  @{ publicKey = $k.publicKey } | ConvertTo-Json | Set-Content -Encoding ascii push-key.json
  Remove-Variable k, json
  Write-Host "Notification key created. The private part is saved only as the GitHub secret VAPID_PRIVATE_KEY." -ForegroundColor Green
} else { Write-Host "Notification key already exists (push-key.json) - kept." }

git add -A
git commit -q -m "App notifications: trades, proposals, sales and alerts"
git pull -q --rebase
git push
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 12
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
if (-not (Select-String -Path (Join-Path $app "index.html") -Pattern "Turn on notifications" -SimpleMatch -Quiet)) { Write-Host "wallet-app\index.html is not the new version - tell Claude." -ForegroundColor Red; return }
Set-Location $app
git add -A
git commit -q -m "Notifications: turn on, test, turn off"
git pull -q --rebase
git push
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
Write-Host "`nNext, on the iPhone: close the wallet app fully, open it from the home screen, Settings -> Turn on notifications." -ForegroundColor Green
