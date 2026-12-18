$ErrorActionPreference = "Stop"

$RepoUrl = "https://github.com/keepliu28/antigravity-sync.git"
$InstallDir = if ($env:AGY_SYNC_INSTALL_DIR) { $env:AGY_SYNC_INSTALL_DIR } else { Join-Path $HOME ".antigravity-sync" }
$SkillDst = Join-Path $HOME ".gemini\config\skills\antigravity-sync"

Write-Host ""
Write-Host "⚡ Installing antigravity-sync (Windows)..." -ForegroundColor Cyan
Write-Host ""

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "❌ Node.js (>= 18) is required. Install via: winget install OpenJS.NodeJS.LTS" -ForegroundColor Red
  exit 1
}

$NodeMajor = [int](node -p "process.versions.node.split('.')[0]")
if ($NodeMajor -lt 18) {
  Write-Host "❌ Node.js >= 18 is required. Please upgrade Node.js." -ForegroundColor Red
  exit 1
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host "❌ git is required. Install via: winget install Git.Git" -ForegroundColor Red
  exit 1
}

if (Test-Path (Join-Path $InstallDir ".git")) {
  Write-Host "🔄 Updating existing installation at $InstallDir..."
  git -C $InstallDir pull --rebase origin main
} else {
  Write-Host "📦 Cloning $RepoUrl -> $InstallDir..."
  if (Test-Path $InstallDir) { Remove-Item -Recurse -Force $InstallDir }
  git clone --depth 1 $RepoUrl $InstallDir
}

# Create shim wrappers in %USERPROFILE%\.local\bin
$BinDir = Join-Path $HOME ".local\bin"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

$ShimCmd = "@echo off`r`nnode `"$InstallDir\bin\cli.mjs`" %*`r`n"
Set-Content -Path (Join-Path $BinDir "antigravity-sync.cmd") -Value $ShimCmd -Encoding ASCII
Set-Content -Path (Join-Path $BinDir "agy-sync.cmd") -Value $ShimCmd -Encoding ASCII

# Add to User PATH if missing
$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($UserPath -notlike "*$BinDir*") {
  [Environment]::SetEnvironmentVariable("Path", "$UserPath;$BinDir", "User")
  $env:Path = "$env:Path;$BinDir"
  Write-Host "✅ Added $BinDir to User PATH" -ForegroundColor Green
}

# Install embedded Antigravity Skill
New-Item -ItemType Directory -Force -Path $SkillDst | Out-Null
Copy-Item -Force (Join-Path $InstallDir "skills\antigravity-sync\SKILL.md") (Join-Path $SkillDst "SKILL.md")

Write-Host "✅ Installed CLI & Antigravity Skill!" -ForegroundColor Green
Write-Host ""
node (Join-Path $InstallDir "bin\cli.mjs") doctor
node (Join-Path $InstallDir "bin\cli.mjs") guide
