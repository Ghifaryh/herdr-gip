$ErrorActionPreference = "Stop"
$src = Join-Path $env:USERPROFILE ".config\herdr-app"
$dst = $PSScriptRoot
$mods = @(
  "better-files",
  "better-changes",
  "better-sidebar",
  "better-tabs",
  "better-config",
  "better-search",
  "branch-pr",
  "branch-issue",
  "estro-board",
  "estro-sidebar-tabs",
  "estro-usage",
  "estro-status"
)

New-Item -ItemType Directory -Force -Path (Join-Path $dst "layouts"), (Join-Path $dst "mods") | Out-Null
Copy-Item (Join-Path $src "layouts\estro.json") (Join-Path $dst "layouts\estro.json") -Force

foreach ($mod in $mods) {
  $from = Join-Path $src "mods\$mod"
  $to = Join-Path $dst "mods\$mod"
  if (-not (Test-Path $from)) { throw "Missing live mod: $from" }
  if (Test-Path $to) { Remove-Item $to -Recurse -Force }
  robocopy $from $to /E /XF gpui-kit.d.ts jsconfig.json *.pyc /XD __pycache__ /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Copy failed for $mod" }
}

Write-Host "Backup refreshed from $src"
