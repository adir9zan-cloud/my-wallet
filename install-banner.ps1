# install-banner.ps1 - the app banner ignores failures that were followed by a successful run,
# and the workflows use the current GitHub building blocks (checkout v5, setup-node v5: Node.js 24).
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
if (Test-Path daily.yml) { Move-Item -Force daily.yml .github\workflows\daily.yml }
if (Test-Path listener.yml) { Move-Item -Force listener.yml .github\workflows\listener.yml }
foreach ($f in @(".github\workflows\daily.yml", ".github\workflows\listener.yml")) {
  if (-not (Select-String -Path $f -Pattern "actions/checkout@v5" -SimpleMatch -Quiet)) { Write-Host "$f is not the new version - tell Claude." -ForegroundColor Red; return }
}
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Workflows: checkout v5 and setup-node v5 (Node.js 24)"
git pull -q --rebase
git push
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 6
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
if (-not (Select-String -Path (Join-Path $app "index.html") -Pattern "a fixed problem clears itself" -SimpleMatch -Quiet)) { Write-Host "wallet-app\index.html is not the new version - tell Claude." -ForegroundColor Red; return }
Set-Location $app
git add -A
git commit -q -m "Health banner: only failures with no later success"
git pull -q --rebase
git push
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
