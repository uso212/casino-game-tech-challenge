# orca_reviewer_gate.ps1 — PowerShell wrapper for orca_reviewer_gate.py
$ErrorActionPreference = "Stop"

function Get-Python {
    foreach ($name in @('python', 'python3', 'py')) {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        if ($cmd) { return $cmd.Source }
    }
    Write-Error "Python is required to run the Orca reviewer gate."
    exit 1
}

$python = Get-Python
$script = Join-Path $PSScriptRoot "orca_reviewer_gate.py"
& $python $script @args
exit $LASTEXITCODE
