# orca_rebind.ps1 — PowerShell wrapper for orca_rebind.py
$ErrorActionPreference = "Stop"

function Get-Python {
    foreach ($name in @('python', 'python3', 'py')) {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        if ($cmd) { return $cmd.Source }
    }
    Write-Error "Python is required to run the Orca rebind helper."
    exit 1
}

$python = Get-Python
$script = Join-Path $PSScriptRoot "orca_rebind.py"
& $python $script @args
exit $LASTEXITCODE
