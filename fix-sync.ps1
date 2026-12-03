# fix-sync.ps1 - every wallet run now starts from the newest files, so runs never overwrite each other.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
git stash -q 2>$null
git pull -q --rebase
git stash pop -q 2>$null
if (Test-Path .\daily.yml) { Move-Item -Force .\daily.yml .github\workflows\daily.yml }
node --test *> $null
if ($LASTEXITCODE -ne 0) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Runs start from the newest state; settings runs touch settings.json only"
git push
Write-Host "`nFixed and uploaded." -ForegroundColor Green
gh run list --limit 5
