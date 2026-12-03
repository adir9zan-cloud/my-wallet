# fix-weekend.ps1 - never treat Saturday or Sunday as a trading day.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
if (-not (Select-String -Path schedule.mjs -Pattern '"weekend"' -Quiet)) { Write-Host "The fixed file is not in place - tell Claude." -ForegroundColor Red; return }
node --test *> $null
if ($LASTEXITCODE -ne 0) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Weekends are never trading days"
git pull -q --rebase
git push
Write-Host "`nUploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 6
