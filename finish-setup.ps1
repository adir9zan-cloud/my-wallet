# finish-setup.ps1 - saves the Claude cloud token to GitHub and starts the first cloud run.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
function Step($t) { Write-Host "`n=== $t ===" -ForegroundColor Cyan }

Step "Creating a Claude cloud token (a browser opens, approve it)"
claude setup-token
Write-Host ""
Write-Host "Select the WHOLE token with the mouse (both lines, from sk-ant- to the end)," -ForegroundColor Yellow
Write-Host "press Ctrl+C to copy, then press Enter here. Do not paste it anywhere." -ForegroundColor Yellow
Read-Host "Press Enter after copying"
Clear-Host   # removes the token from the screen

$raw = (Get-Clipboard -Raw) -replace '\s', ''          # joins the two lines
$m = [regex]::Match($raw, 'sk-ant-[A-Za-z0-9_-]{40,}')
if (-not $m.Success) {
  Write-Host "No Claude token found in the clipboard. Run .\finish-setup.ps1 again." -ForegroundColor Red
  Set-Clipboard -Value " "
  return
}
$m.Value | gh secret set CLAUDE_CODE_OAUTH_TOKEN
Set-Clipboard -Value " "   # wipe it from the clipboard
Write-Host "Claude token saved to GitHub (length $($m.Value.Length))" -ForegroundColor Green
gh secret list

Step "Uploading the latest code and starting the first cloud run"
git add -A
git diff --cached --quiet; if ($LASTEXITCODE -ne 0) { git commit -m "Use Opus, add setup scripts" }
git push
gh workflow run daily.yml
Write-Host "Waiting 30 seconds for GitHub to start it..."
Start-Sleep 30
gh run list --limit 3
Write-Host "`nIn about 3-5 minutes check again with:  gh run list --limit 3" -ForegroundColor Green
Write-Host "A green check + a Telegram message = everything works."
