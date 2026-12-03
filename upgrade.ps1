# upgrade.ps1 - installs the full system from the handoff file, makes my-wallet public
# (no token needed by the phone app), updates the app, and starts a test run in the cloud.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
function Step($t) { Write-Host "`n=== $t ===" -ForegroundColor Cyan }
$owner = (gh api user --jq .login)
$id = (gh api user --jq .id)
if (-not $owner) { Write-Host "Not signed in to GitHub. Run: gh auth login" -ForegroundColor Red; return }
$noreply = "$id+$owner@users.noreply.github.com"   # keeps your real email out of the public history

# A public repo shows every past commit, so each repo gets one fresh commit with the private email removed.
function Publish-Fresh($dir, $message) {
  Push-Location $dir
  git config user.name $owner
  git config user.email $noreply
  git checkout --orphan fresh-main 2>$null | Out-Null
  git add -A
  git commit -q -m $message
  git branch -D main 2>$null | Out-Null
  git branch -m main
  git push -f -u origin main
  Pop-Location
}

Step "Getting the latest wallet from the cloud"
git stash -q 2>$null
git pull -q --rebase
git stash pop -q 2>$null

Step "Placing the new files"
if (Test-Path .\daily.yml) { New-Item -ItemType Directory -Force .github\workflows | Out-Null; Move-Item -Force .\daily.yml .github\workflows\daily.yml }

Step "Running the 48 tests"
node --test 2>&1 | Select-String -Pattern "^# (tests|pass|fail)"
node --test *> $null
if ($LASTEXITCODE -ne 0) { Write-Host "Tests failed - nothing was uploaded. Send Claude the output of: node --test" -ForegroundColor Red; return }

Step "Uploading my-wallet (fresh history, no private email)"
Publish-Fresh $PSScriptRoot "Full multi-agent paper wallet"

Step "Making my-wallet public (secrets stay hidden in GitHub Secrets)"
gh repo edit "$owner/my-wallet" --visibility public --accept-visibility-change-consequences
gh secret list

Step "Updating the phone app"
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
if (Test-Path $app) { Publish-Fresh $app "Wallet app: agents screen, no token needed" }

Step "Test run in the cloud (weekly report, sends Telegram)"
gh workflow run daily.yml -f mode=weekly
Write-Host "Waiting 2 minutes..."
Start-Sleep 120
gh run list --limit 3
Write-Host "`nApp: https://$owner.github.io/wallet-app/  (pull down / tap refresh in the app)" -ForegroundColor Green
Write-Host "If the top run shows *, wait a minute and run: gh run list --limit 3"
