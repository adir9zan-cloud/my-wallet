# install-global.ps1 - market-wide premarket movers: up to 5 stocks from the whole US market moving +3% to +15%
# before the open (price > $10, avg volume > 1M, market cap > $2B, NYSE/NASDAQ, no ETFs/OTC), added to the morning list,
# with a reason in the brief, tracked separately in the journal, weekly and two-week reviews.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$checks = @(
  @{ f = "global.mjs";     p = "export async function findPremarketMovers" },
  @{ f = "data.mjs";       p = "export async function yahooSession" },
  @{ f = "agent.mjs";      p = "findPremarketMovers({" },
  @{ f = "day.mjs";        p = "const globalSet" },
  @{ f = "journal.mjs";    p = "export const sourceOf" },
  @{ f = "learn.mjs";      p = "export function bySource" },
  @{ f = "snapshot.mjs";   p = "e.global" },
  @{ f = "learn.test.mjs"; p = "import { bySource } from" }
)
foreach ($c in $checks) { if (-not (Select-String -Path $c.f -Pattern $c.p -SimpleMatch -Quiet)) { Write-Host "$($c.f) is not the new version - tell Claude." -ForegroundColor Red; return } }
node --test *> test-output.txt
$ok = ($LASTEXITCODE -eq 0)
Get-Content test-output.txt | Select-String -Pattern "(tests|pass|fail) \d+" | Select-Object -Last 3
Remove-Item test-output.txt
if (-not $ok) { Write-Host "Tests failed - nothing uploaded. Run: node --test" -ForegroundColor Red; return }
git add -A
git commit -q -m "Market-wide premarket movers in the morning list (+3% to +15%), tracked separately"
git pull -q --rebase
git push
if ($LASTEXITCODE -ne 0) { Write-Host "Upload failed (network?). Run again: git push" -ForegroundColor Yellow }
Write-Host "`nUploaded:" -ForegroundColor Green
git show --stat --oneline HEAD | Select-Object -First 12
