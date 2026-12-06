# orca_dispatch.ps1 — PowerShell wrapper for orca_dispatch.py
$ErrorActionPreference = "Stop"

function Get-Python {
    foreach ($name in @('python', 'python3', 'py')) {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        if ($cmd) { return $cmd.Source }
    }
    Write-Error "Python is required to run the Orca dispatch engine."
    exit 1
}

$python = Get-Python
$script = Join-Path $PSScriptRoot "orca_dispatch.py"
& $python $script @args
exit $LASTEXITCODE
