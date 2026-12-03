$demoTempDir = Join-Path $env:TEMP "VaniDeskTempDemo"
New-Item -ItemType Directory -Force -Path $demoTempDir | Out-Null

1..25 | ForEach-Object {
    $filePath = Join-Path $demoTempDir "cache_junk_$_ .tmp"
    ("Temporary cache data block #{0} - {1}" -f $_, (Get-Date)) | Out-File -FilePath $filePath -Encoding UTF8
}

$count = (Get-ChildItem -Path $demoTempDir -File).Count
Write-Output "Simulated issue: Created $count temporary files in $demoTempDir"