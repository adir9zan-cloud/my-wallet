# fix-telegram.ps1 - re-saves the Telegram secrets in GitHub and re-runs the cloud job.
# The token is read from your clipboard and never shown on screen.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot

Write-Host "1) In Telegram on this computer, open BotFather and click the NEWEST token (it says Copied)." -ForegroundColor Cyan
Read-Host "2) Then press Enter here"
$m = [regex]::Match(((Get-Clipboard -Raw) + ""), '\d{6,}:[A-Za-z0-9_-]{35}')
if (-not $m.Success) { Write-Host "No bot token in the clipboard. Copy it and run .\fix-telegram.ps1 again." -ForegroundColor Red; return }
$token = $m.Value
Set-Clipboard -Value " "

try { $me = Invoke-RestMethod "https://api.telegram.org/bot$token/getMe" }
catch { Write-Host "Telegram says this token is not valid (old/revoked). Copy the newest one and run again." -ForegroundColor Red; return }
Write-Host "Token OK - bot @$($me.result.username)" -ForegroundColor Green

$chat = $null
while (-not $chat) {
  try { $chat = ((Invoke-RestMethod "https://api.telegram.org/bot$token/getUpdates").result | ForEach-Object { $_.message.chat.id } | Where-Object { $_ } | Select-Object -First 1) } catch { }
  if (-not $chat) { Read-Host "Send your bot a message in Telegram (e.g. hello), then press Enter" }
}
Write-Host "Chat id found" -ForegroundColor Green

$body = @{ chat_id = "$chat"; text = "Test from my-wallet setup - if you see this, Telegram works." } | ConvertTo-Json
$test = Invoke-RestMethod -Method Post -ContentType "application/json; charset=utf-8" -Uri "https://api.telegram.org/bot$token/sendMessage" -Body ([Text.Encoding]::UTF8.GetBytes($body))
if (-not $test.ok) { Write-Host "Test message failed." -ForegroundColor Red; return }
Write-Host "Test message sent - check Telegram" -ForegroundColor Green

# --body passes the exact value (no hidden line break from a pipe)
gh secret set TELEGRAM_BOT_TOKEN --body $token
gh secret set TELEGRAM_CHAT_ID --body "$chat"
Remove-Variable token

gh workflow run daily.yml
Write-Host "Cloud run started. Waiting 90 seconds..."
Start-Sleep 90
gh run list --limit 3
Write-Host "If the top line still shows *, wait a minute and run: gh run list --limit 3"
