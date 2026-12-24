param([switch]$Full)
# Local gate for quant-pilot-next. Run from repo root:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\gate.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\gate.ps1 -Full   (also runs DB-hitting verify scripts)
# Pure ASCII only (PowerShell 5.1 parses .ps1 with the system ANSI code page).

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

function Stop-Gate([string]$step, [string]$msg) {
  Write-Host ("GATE FAIL: {0} - {1}" -f $step, $msg)
  exit 1
}

# --- 0. sanity: must be a git repo ---
git rev-parse --is-inside-work-tree *> $null
if ($LASTEXITCODE -ne 0) { Stop-Gate 'git' 'not a git work tree' }

# --- 1. type check ---
Write-Host '[1/4] pnpm exec tsc --noEmit'
pnpm exec tsc --noEmit
if ($LASTEXITCODE -ne 0) { Stop-Gate 'tsc' 'type errors (see above)' }
Write-Host '  tsc OK'

# --- 2. secret / ignore guard (file names only; values are never read) ---
Write-Host '[2/4] secret and legacy guard'
$changed = @()
$hasHead = $false
git rev-parse --verify HEAD *> $null
if ($LASTEXITCODE -eq 0) { $hasHead = $true }
if ($hasHead) {
  $changed += git -c core.quotepath=false diff --name-only HEAD
} else {
  $changed += git -c core.quotepath=false diff --name-only
  $changed += git -c core.quotepath=false diff --cached --name-only
}
$changed += git -c core.quotepath=false ls-files --others --exclude-standard
$changed = $changed | Where-Object { $_ -and $_.Trim().Length -gt 0 } | Sort-Object -Unique

if ($changed.Count -eq 0) {
  Write-Host '  changed files: (none)'
} else {
  Write-Host ("  changed files ({0}):" -f $changed.Count)
  foreach ($f in $changed) { Write-Host ("    {0}" -f $f) }
}

$bad = @()
foreach ($f in $changed) {
  $p = $f -replace '\\', '/'
  if ($p -match '(^|/)\.env($|\.)' -and $p -ne '.env.example' -and $p -notmatch '(^|/)\.env\.example$') { $bad += "$p (env file)" }
  if ($p -match '^logs/|^dev\.log$|^\.claude/|^node_modules/|^\.next/|^\.opensaas/|^prisma/schema\.prisma$') { $bad += "$p (ignored path must not be committed)" }
}
$bad = $bad | Sort-Object -Unique
if ($bad.Count -gt 0) {
  foreach ($b in $bad) { Write-Host ("  FORBIDDEN: {0}" -f $b) }
  Stop-Gate 'secret-guard' 'changed files include ignored/secret paths'
}

# tracked tree must also stay free of secret/ignored paths
$tracked = git -c core.quotepath=false ls-files
$trackedBad = @()
foreach ($f in $tracked) {
  $p = $f -replace '\\', '/'
  if ($p -match '(^|/)\.env($|\.)' -and $p -notmatch '(^|/)\.env\.example$') { $trackedBad += "$p (env file is tracked)" }
  if ($p -match '^logs/|^dev\.log$|^\.claude/|^node_modules/|^\.next/|^\.opensaas/|^prisma/schema\.prisma$') { $trackedBad += "$p (ignored path is tracked)" }
}
if ($trackedBad.Count -gt 0) {
  foreach ($b in $trackedBad) { Write-Host ("  FORBIDDEN: {0}" -f $b) }
  Stop-Gate 'secret-guard' 'git index contains secret/ignored paths'
}
Write-Host ("  guard OK ({0} tracked files checked)" -f $tracked.Count)

# --- 3. legacy schema warning (do not fail) ---
Write-Host '[3/4] legacy schema note'
$legacyTouched = @()
foreach ($f in $changed) {
  $p = $f -replace '\\', '/'
  if ($p -eq 'prisma/legacy/schema.sql' -or $p -eq 'prisma/legacy-models.ts') { $legacyTouched += $p }
}
if ($legacyTouched.Count -gt 0) {
  Write-Host '  WARNING: legacy schema/model changed:'
  foreach ($l in $legacyTouched) { Write-Host ("    {0}" -f $l) }
  Write-Host '  Verify against live DDL (prisma/legacy/schema.sql); pnpm db:push must show NO drops / data loss.'
  Write-Host '  Legacy tables are read-only for this repo: do not alter columns or indexes.'
} else {
  Write-Host '  no legacy schema/model changes'
}

# --- 4. optional DB-hitting regression scripts ---
if ($Full) {
  Write-Host '[4/4] full verify scripts (reads the live database)'
  pnpm exec tsx scripts/verify-valuation.mts
  if ($LASTEXITCODE -ne 0) { Stop-Gate 'verify-valuation' 'script failed' }
  pnpm exec tsx --import ./scripts/tsx-server-only-hook.mts scripts/verify-reports.mts
  if ($LASTEXITCODE -ne 0) { Stop-Gate 'verify-reports' 'script failed' }
} else {
  Write-Host '[4/4] full verify scripts skipped (use -Full to run)'
}

# --- summary of working tree ---
Write-Host 'git status --short:'
$st = git status --short
if ($st) { foreach ($line in $st) { Write-Host ("  {0}" -f $line) } } else { Write-Host '  (clean)' }

Write-Host 'GATE OK'
exit 0
