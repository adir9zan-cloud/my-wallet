# setup-telegram.ps1 - steps 8 and 9 of the guide (Telegram + daily cloud run).
# Tokens are read HIDDEN (nothing shows on screen), so the output is safe to share.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
function Step($t) { Write-Host "`n=== $t ===" -ForegroundColor Cyan }
function Read-Secret($prompt) {
  $s = Read-Host $prompt -AsSecureString
  [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)).Trim()
}

# ---- Step 8: Telegram ----
Step "Telegram bot token"
Write-Host "Copy the token from BotFather, then right-click below and press Enter."
Write-Host "Nothing will appear while you paste. That is on purpose."
$token = $null
while (-not $token) {
  $raw = Read-Secret "Bot token (hidden)"
  $m = [regex]::Match($raw, '\d{6,}:[A-Za-z0-9_-]{35}')   # keeps only the token, drops extra text like a time
  if (-not $m.Success) { Write-Host "That doesn't look like a bot token. Try again." -ForegroundColor Yellow; continue }
  try {
    $me = Invoke-RestMethod "https://api.telegram.org/bot$($m.Value)/getMe"
    Write-Host "Token OK - bot @$($me.result.username)" -ForegroundColor Green
    $token = $m.Value
  } catch { Write-Host "Telegram rejected that token (maybe an old revoked one). Copy the newest one and try again." -ForegroundColor Yellow }
}
$env:TELEGRAM_BOT_TOKEN = $token

Step "Finding your chat id"
$chat = $null
while (-not $chat) {
  try {
    $r = Invoke-RestMethod "https://api.telegram.org/bot$token/getUpdates"
    $chat = ($r.result | ForEach-Object { $_.message.chat.id } | Where-Object { $_ } | Select-Object -First 1)
  } catch { }
  if (-not $chat) { Read-Host "No message yet. Open your bot in Telegram, press Start, send 'hello', then press Enter here" }
}
$env:TELEGRAM_CHAT_ID = "$chat"
Write-Host "Chat id found" -ForegroundColor Green

Step "Test run - the report should arrive in Telegram (about a minute)"
node agent.mjs

# ---- Step 9: daily run on GitHub ----
Step "Saving Telegram secrets to GitHub"
$token | gh secret set TELEGRAM_BOT_TOKEN
"$chat" | gh secret set TELEGRAM_CHAT_ID

Step "Cloud token for Claude"
Write-Host "A browser opens. Approve, then copy the long token PowerShell prints (starts with sk-ant-)."
Write-Host "Do NOT paste it anywhere except the hidden box that follows."
claude setup-token
$claudeToken = Read-Secret "Paste the Claude token (hidden)"
$claudeToken | gh secret set CLAUDE_CODE_OAUTH_TOKEN
Remove-Variable claudeToken, token
gh secret list

Step "Uploading the latest code (Opus model) and starting the first cloud run"
git add -A
git diff --cached --quiet; if ($LASTEXITCODE -ne 0) { git commit -m "Use Opus, add Telegram setup" }
git push
gh workflow run daily.yml
Start-Sleep 20
gh run list --limit 3
Write-Host "`nDone. It now runs Mon-Fri at 21:37 UTC and reports to Telegram." -ForegroundColor Green
Write-Host "Before editing files locally, always run: git pull"
