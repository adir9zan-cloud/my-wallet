# install-review.ps1 - full review fixes: near-miss line on every report, sectors for market-wide stocks,
# market-wide mark on proposals, Telegram retries and a saved error text.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$checks = @(
  @{ f = "day.mjs";        p = '...nearLine(), ...(openLine(w)' },
  @{ f = "day.mjs";        p = 'market-wide premarket mover' },
  @{ f = "global.mjs";     p = 'export async function fetchSector' },
  @{ f = "telegram.mjs";   p = 'Retries a network failure' },
  @{ f = "agent.mjs";      p = 'state.telegramError' },
  @{ f = "learn.test.mjs"; p = 'review: Telegram retries a network blip' }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add day.mjs global.mjs telegram.mjs agent.mjs learn.test.mjs install-review.ps1
git commit -q -m "Review fixes: near-miss line on every report, sectors for market-wide stocks, Telegram retries"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Upload failed (network?). Run again: git push" -ForegroundColor Yellow; return }
Write-Host "`nUploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 8
