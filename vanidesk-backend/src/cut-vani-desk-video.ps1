$capturesDir = "C:\Users\lenovo\Videos\Captures"
$inputFile = Get-ChildItem -Path $capturesDir -Filter "VaniDesk*mp4" |
  Where-Object { $_.Name -notlike "*Final_Cut*" } |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1

if (-not $inputFile) {
  Write-Host "Video file not found in $capturesDir" -ForegroundColor Red
  exit 1
}

$outputFile = Join-Path $capturesDir "VaniDesk_Final_Cut.mp4"

$fc = '[0:v]trim=start=20:end=65,setpts=PTS-STARTPTS[v1];' +
      '[0:a]atrim=start=20:end=65,asetpts=PTS-STARTPTS[a1];' +
      '[0:v]trim=start=72:end=109,setpts=PTS-STARTPTS[v2];' +
      '[0:a]atrim=start=72:end=109,asetpts=PTS-STARTPTS[a2];' +
      '[0:v]trim=start=177:end=195.1,setpts=PTS-STARTPTS[v3];' +
      '[0:a]atrim=start=177:end=195.1,asetpts=PTS-STARTPTS[a3];' +
      '[v1][a1][v2][a2][v3][a3]concat=n=3:v=1:a=1[outv][outa]'

Write-Host "Source: $($inputFile.FullName)" -ForegroundColor Cyan
Write-Host "Output: $outputFile" -ForegroundColor Cyan

& ffmpeg -y -i "$($inputFile.FullName)" `
  -filter_complex $fc `
  -map "[outv]" -map "[outa]" `
  -c:v libx264 -crf 20 -preset fast `
  -c:a aac -b:a 128k `
  "$outputFile"

if ($LASTEXITCODE -eq 0 -and (Test-Path $outputFile)) {
  Write-Host "Done! Created: $outputFile" -ForegroundColor Green
} else {
  Write-Host "ffmpeg failed. Verify ffmpeg works in a new terminal." -ForegroundColor Red
}
