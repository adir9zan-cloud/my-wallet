# setup.ps1 - does steps 3, 4, 8 and 9 of the wallet guide for you.
# Run from inside the unzipped my-wallet folder:
#   powershell -ExecutionPolicy Bypass -File .\setup.ps1
# It stops and waits whenever YOU need to sign in or paste a token.
# Tokens are typed into this window only; they never go into files or chat.

$ErrorActionPreference = "Continue"   # native tools report errors via exit codes
function Step($t) { Write-Host "`n=== $t ===" -ForegroundColor Cyan }
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" +
              [Environment]::GetEnvironmentVariable("Path", "User") + ";" +
              "$env:USERPROFILE\.local\bin"
}
function Has($cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }

# ---- Step 3: install the tools (skips anything already installed) ----
Step "Installing Git, GitHub CLI, Node.js LTS, VS Code"
if (-not (Has "winget")) { throw "winget is missing. Install 'App Installer' from the Microsoft Store, then run again." }
$apps = @{ git = "Git.Git"; gh = "GitHub.cli"; node = "OpenJS.NodeJS.LTS"; code = "Microsoft.VisualStudioCode" }
foreach ($cmd in $apps.Keys) {
  if (Has $cmd) { Write-Host "$cmd already installed" }
  else { winget install --id $apps[$cmd] -e --accept-source-agreements --accept-package-agreements }
}
Refresh-Path
$nodeMajor = [int]((node --version).TrimStart("v").Split(".")[0])
if ($nodeMajor -lt 22) { throw "Node $nodeMajor found, need 22+. Run: winget upgrade OpenJS.NodeJS.LTS" }

Step "Installing Claude Code (official installer from claude.ai)"
if (-not (Has "claude")) { irm https://claude.ai/install.ps1 | iex; Refresh-Path }
claude --version

# ---- Sign-ins: these are yours to do ----
Step "Git name and email"
if (-not (git config --global user.name)) {
  git config --global user.name  (Read-Host "Your name")
  git config --global user.email (Read-Host "Your email")
}

Step "Sign in to GitHub (a browser opens; choose GitHub.com, HTTPS, Y, web browser)"
gh auth status 2>$null; if ($LASTEXITCODE -ne 0) { gh auth login }

Step "Sign in to Claude (a browser opens). When Claude is waiting for a message, type /exit"
Read-Host "Press Enter to open Claude"
claude
claude -p "say hello"

# ---- Step 4: move the project to Documents and create the private repo ----
Step "Creating ~\Documents\my-wallet and the private GitHub repo"
$dest = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "my-wallet"
if ((Resolve-Path .).Path -ne $dest) {
  New-Item -ItemType Directory -Force $dest | Out-Null
  Get-ChildItem -Force $PSScriptRoot | Copy-Item -Destination $dest -Recurse -Force
}
Set-Location $dest
if (Test-Path .\daily.yml) { New-Item -ItemType Directory -Force .github\workflows | Out-Null; Move-Item -Force .\daily.yml .github\workflows\daily.yml }
node --test
if (-not (Test-Path .git)) { git init -b main }
git add -A
git diff --cached --quiet; if ($LASTEXITCODE -ne 0) { git commit -m "First commit" }
gh repo view my-wallet 2>$null
if ($LASTEXITCODE -ne 0) { gh repo create my-wallet --private --source . --push } else { git push }

Step "First local run (about a minute)"
node agent.mjs

# ---- Step 8: Telegram ----
Step "Telegram bot"
Write-Host "In Telegram: open @BotFather (blue check), send /newbot, pick a name and a username ending in 'bot'."
Write-Host "Then open your new bot, press Start and send it any message (e.g. hello)."
Read-Host "Press Enter when done"
$env:TELEGRAM_BOT_TOKEN = Read-Host "Paste the bot token from BotFather"
$chat = $null
for ($i = 0; $i -lt 5 -and -not $chat; $i++) {
  $r = Invoke-RestMethod "https://api.telegram.org/bot$($env:TELEGRAM_BOT_TOKEN)/getUpdates"
  $chat = ($r.result | ForEach-Object { $_.message.chat.id } | Select-Object -First 1)
  if (-not $chat) { Read-Host "No message found yet. Send the bot another message, then press Enter" }
}
if (-not $chat) { throw "Could not find your chat id. Check the token and that you pressed Start." }
$env:TELEGRAM_CHAT_ID = "$chat"
Write-Host "Chat id: $chat"
node agent.mjs   # this run should arrive in Telegram

# ---- Step 9: run every day on GitHub ----
Step "Cloud token for Claude (a browser opens; copy the token it prints)"
claude setup-token
$claudeToken = Read-Host "Paste the token that was just printed"
$claudeToken           | gh secret set CLAUDE_CODE_OAUTH_TOKEN
$env:TELEGRAM_BOT_TOKEN | gh secret set TELEGRAM_BOT_TOKEN
$env:TELEGRAM_CHAT_ID   | gh secret set TELEGRAM_CHAT_ID
Remove-Variable claudeToken
gh secret list

Step "First cloud run"
gh workflow run daily.yml
Start-Sleep 20
gh run list --limit 3
Write-Host "`nDone. From now on it runs Mon-Fri at 21:37 UTC and reports to Telegram." -ForegroundColor Green
Write-Host "Before editing locally, always run: git pull"
