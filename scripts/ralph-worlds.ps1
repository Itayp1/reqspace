# Ralph for the Electron e2e worlds: takes the unchecked worlds from docs/plans/electron-plan.md, 2 at a time,
# one fresh `claude -p` agent per world (in parallel). Each agent runs its world, fixes test/fixture bugs, reports app bugs.
# Usage: pwsh scripts/ralph-worlds.ps1 [-Parallel 2] [-MaxRounds 10] [-Model sonnet] [-Worlds admin,auth]
param(
  [int]$Parallel = 2,
  [int]$MaxRounds = 10,
  [string]$Model = 'sonnet',
  [string[]]$Worlds = @(),
  [string]$Plan = 'docs/plans/electron-plan.md'
)
$ErrorActionPreference = 'Continue'
Set-Location (Split-Path $PSScriptRoot -Parent)
$resDir = 'docs/plans/electron-results'
New-Item -ItemType Directory -Force $resDir | Out-Null

function Get-OpenWorlds {
  # lines like "- [ ] platform (11) ..." or "- [~] admin (6) ..."; [x] is done
  $w = Select-String -Path $Plan -Pattern '^- \[( |~)\] ([a-z-]+) ' | ForEach-Object { $_.Matches[0].Groups[2].Value }
  if ($Worlds.Count) { $w = $w | Where-Object { $Worlds -contains $_ } }
  return @($w)
}

function Set-Mark($world, $mark) {
  $c = Get-Content $Plan -Raw -Encoding UTF8
  $c = [regex]::Replace($c, "(?m)^- \[[ ~x]\] $world ", "- [$mark] $world ")
  Set-Content $Plan $c -Encoding UTF8 -NoNewline
}

$tried = @()
for ($round = 1; $round -le $MaxRounds; $round++) {
  $open = Get-OpenWorlds | Where-Object { $tried -notcontains $_ }
  if (-not $open.Count) { Write-Host 'Ralph: every open world was tried once this run.'; break }
  $batch = @($open | Select-Object -First $Parallel)
  Write-Host "=== Round ${round}: $($batch -join ', ') ==="
  $jobs = @()
  for ($slot = 0; $slot -lt $batch.Count; $slot++) {
    $w = $batch[$slot]
    $port = 3310 + $slot; $cport = 5380 + $slot
    $out = "$env:TEMP/el/$w"
    New-Item -ItemType Directory -Force $out | Out-Null
    $prompt = @"
You own the Electron e2e world '$w' (tests/e2e/$w/). Read CLAUDE.md and docs/plans/electron-plan.md first.
1. Run the world ONCE in one invocation, Electron only, with your own ports and results dir (PowerShell):
   `$env:PORT=$port; `$env:CLIENT_PORT=$cport; `$env:REQSPACE_TARGET='electron'; `$env:REQSPACE_RESULTS_DIR='$out'; `$env:REQSPACE_ELECTRON_TIMEOUT_MS='15000'
   pnpm exec playwright test tests/e2e/$w/ --project=electron --retries=0 --output='$out/pw' --reporter=line
   Another agent runs another world at the same time on other ports: never touch their ports, never kill processes you did not start, never run the full suite.
2. Classify every failure: (a) test bug or browser-only assumption, (b) Electron fixture limitation (tests/e2e/electron-target.ts), (c) real app bug, (d) load flakiness (re-run that single test alone; 0xC0000142 / 'Process failed to launch' = machine load, not a bug).
3. Fix (a) in the spec and (b) in the fixture with the smallest change; re-run only the touched specs. Do NOT fix (c): describe it. Do not edit playwright.config.ts or other worlds' specs. Do not commit and do not edit the plan: the Ralph script commits.
4. Keep a short progress log: append one line `HH:mm:ss <what you are doing / just finished / what is next>` to $env:TEMP/el/$w.progress.log (use Add-Content) at every step: before each test run, after its result, before each fix, when stuck. The user reads it to see whether you are stuck or going wrong, so be brief and honest.
5. Write docs/plans/electron-results/$w.md: first line exactly 'STATUS: GREEN' (all pass or only proven-load flakes) or 'STATUS: OPEN', then pass/fail counts, a table of each failure with its class, what you changed, and any app bugs for the user.
"@
    $jobs += Start-Job -ArgumentList $prompt, $Model, (Get-Location).Path -ScriptBlock {
      param($p, $m, $dir)
      Set-Location $dir
      claude -p $p --model $m --permission-mode bypassPermissions 2>&1
    }
  }
  $jobs | Wait-Job | Receive-Job | Select-Object -Last 40
  $jobs | Remove-Job
  foreach ($w in $batch) {
    $tried += $w
    $r = "$resDir/$w.md"
    if ((Test-Path $r) -and ((Get-Content $r -TotalCount 1) -match '^STATUS: GREEN')) { Set-Mark $w 'x' }
    else { Set-Mark $w '~' }
  }
  git add docs/plans tests scripts/ralph-worlds.ps1
  git commit -m "test(e2e): electron worlds round $round ($($batch -join ', '))" 2>&1 | Select-Object -Last 3
}
Write-Host 'Done. Review git log and docs/plans/electron-results; merge/push dev yourself (patch bump per CLAUDE.md).'
