# fix-sync2.ps1 - uploads the two fixes (no stash this time) and shows exactly what was uploaded.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
if (Test-Path .\daily.yml) { Move-Item -Force .\daily.yml .github\workflows\daily.yml }
$okYml = Select-String -Path .github\workflows\daily.yml -Pattern "ref: main" -Quiet
$okAgent = Select-String -Path agent.mjs -Pattern 'mode !== "settings"' -Quiet
if (-not ($okYml -and $okAgent)) { Write-Host "The fixed files are not in place - tell Claude." -ForegroundColor Red; return }
node --test *> $null
if ($LASTEXITCODE -ne 0) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Runs start from the newest state; save retries; settings runs touch settings.json only"
git pull -q --rebase
git push
Write-Host "`nUploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 8
