# install-data.ps1 - DATA.md: one file with everything, rewritten after every run, plus a button in the app.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
if (Test-Path daily.yml) { Move-Item -Force daily.yml .github\workflows\daily.yml }
$checks = @(
  @{ f = "snapshot.mjs";                p = "export function buildSnapshot" },
  @{ f = "agent.mjs";                   p = "writeSnapshot(" },
  @{ f = "learn.test.mjs";              p = "DATA.md: one file" },
  @{ f = ".github\workflows\daily.yml"; p = "learning.json DATA.md" }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "DATA.md: everything in one file, rewritten after every run"
git pull -q --rebase
git push
Write-Host "`nWallet uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 8
$app = Join-Path (Split-Path $PSScriptRoot) "wallet-app"
if (-not (Select-String -Path (Join-Path $app "index.html") -Pattern "All data in one file" -SimpleMatch -Quiet)) { Write-Host "wallet-app\index.html is not the new version - tell Claude." -ForegroundColor Red; return }
Set-Location $app
git add -A
git commit -q -m "Button: all data in one file (DATA.md)"
git pull -q --rebase
git push
Write-Host "`nApp uploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 5
