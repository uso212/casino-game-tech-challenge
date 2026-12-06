# orca_frontier_intake.ps1 — PowerShell wrapper for orca_frontier_intake.py
$ErrorActionPreference = "Stop"

function Get-Python {
    foreach ($name in @('python', 'python3', 'py')) {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        if ($cmd) { return $cmd.Source }
    }
    Write-Error "Python is required to run the Orca frontier intake."
    exit 1
}

$python = Get-Python
$script = Join-Path $PSScriptRoot "orca_frontier_intake.py"
& $python $script @args
exit $LASTEXITCODE
