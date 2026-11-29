# Ralph loop: each iteration starts a fresh Sonnet session that does the FIRST unchecked part of the plan, then exits.
# Usage: pwsh scripts/ralph.ps1 [-Plan docs/plans/e2e-speedup.md] [-Max 12] [-Branch perf/e2e-speedup] [-Model sonnet]
param(
  [string]$Plan = 'docs/plans/e2e-speedup.md',
  [int]$Max = 12,
  [string]$Branch = 'perf/e2e-speedup',
  [string]$Model = 'sonnet'
)
$ErrorActionPreference = 'Continue'
Set-Location (Split-Path $PSScriptRoot -Parent)

if ((git branch --show-current) -ne $Branch) {
  if (git branch --list $Branch) { git checkout $Branch } else { git checkout -b $Branch }
}

$prompt = "Read $Plan and CLAUDE.md. Do ONLY the first unchecked part, following the rules at the top of the plan. Tick it, commit, stop."

for ($i = 1; $i -le $Max; $i++) {
  $open = (Select-String -Path $Plan -Pattern '^- \[ \]').Count
  if ($open -eq 0) { Write-Host "Ralph: all parts done."; break }
  Write-Host "=== Ralph iteration $i/$Max ($open parts left) ==="
  $before = git rev-parse HEAD
  claude -p $prompt --model $Model --permission-mode bypassPermissions
  if ($LASTEXITCODE -ne 0) { Write-Host "claude exited $LASTEXITCODE, stopping."; break }
  if ((git rev-parse HEAD) -eq $before) { Write-Host "No new commit this iteration, stopping to avoid a loop."; break }
}
Write-Host "Done. Review: git log --oneline $Branch; merge to dev yourself (patch bump per CLAUDE.md)."
