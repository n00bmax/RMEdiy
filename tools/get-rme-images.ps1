<#
Download RME's product pictures from their press archive and unpack them.

  powershell -ExecutionPolicy Bypass -File tools\get-rme-images.ps1 -List
  powershell -ExecutionPolicy Bypass -File tools\get-rme-images.ps1
  powershell -ExecutionPolicy Bypass -File tools\get-rme-images.ps1 -Only ufx,adi_2 -Out D:\rme

-List   show what there is and how large, and download nothing
-Only   words to look for in the page or file name
-Out    where to put the pictures, one folder per product page
-KeepZips   keep each archive next to its pictures
-Parallel   how many downloads run at once, 4 unless told otherwise

Run it again to carry on after a stop: finished archives are skipped and a
partial download continues. The pictures are RME's; see their press page for
what they may be used for.
#>
param(
  [string]$Out = (Join-Path ([Environment]::GetFolderPath('MyPictures')) 'RME press images'),
  [string[]]$Only = @(),
  [switch]$List,
  [switch]$KeepZips,
  [int]$Parallel = 4
)

$ErrorActionPreference = 'Stop'
$Site = 'https://www.archiv.rme-audio.de'
$Index = "$Site/en/press/images.php"
$SpareBytes = 1GB      # always leave this much of the disk free
# "-Only a,b" arrives as one word when the script is started with -File.
$Out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out)
$Only = @($Only | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem

function Get-PageText([string]$Url) {
  $text = & curl.exe -s -L --fail --retry 2 -m 60 $Url
  if ($LASTEXITCODE -ne 0) { throw "could not read $Url (curl $LASTEXITCODE)" }
  return $text -join "`n"
}

function Get-Links([string]$Html, [string]$Base, [string]$Pattern) {
  [regex]::Matches($Html, 'href\s*=\s*["'']([^"'']+)["'']', 'IgnoreCase') |
    ForEach-Object { $_.Groups[1].Value.Trim() } |
    Where-Object { $_ -match $Pattern } |
    ForEach-Object { (New-Object Uri ([Uri]$Base), $_).AbsoluteUri } |
    Where-Object { ([Uri]$_).Host -match '(^|\.)(rme-audio\.de|audioag\.com)$' } |
    Select-Object -Unique
}

# Runs one curl over many addresses, eight at a time.
function Invoke-CurlEach([string[]]$Urls, [string[]]$Files, [string[]]$Options) {
  $config = [IO.Path]::GetTempFileName()
  try {
    $lines = for ($i = 0; $i -lt $Urls.Count; $i++) {
      'url = "{0}"' -f $Urls[$i]
      'output = "{0}"' -f ($Files[$i] -replace '\\', '/')
    }
    [IO.File]::WriteAllLines($config, [string[]]$lines)
    & curl.exe -s -L --fail --retry 2 -m 60 --parallel --parallel-max 8 @Options -K $config
  } finally { Remove-Item -LiteralPath $config }
}

# The text of each page, by address. A page that cannot be read is left out.
function Get-Pages([string[]]$Urls) {
  $folder = Join-Path ([IO.Path]::GetTempPath()) ('rme-pages-' + [guid]::NewGuid())
  [void](New-Item -ItemType Directory -Path $folder)
  $text = [ordered]@{}
  try {
    $files = @(for ($i = 0; $i -lt $Urls.Count; $i++) { Join-Path $folder "$i.html" })
    Invoke-CurlEach $Urls $files @()
    for ($i = 0; $i -lt $Urls.Count; $i++) {
      if (Test-Path -LiteralPath $files[$i]) { $text[$Urls[$i]] = [IO.File]::ReadAllText($files[$i]) }
      else { Write-Warning "could not read $($Urls[$i])" }
    }
  } finally { Remove-Item -LiteralPath $folder -Recurse }
  return $text
}

# The size of each file in bytes, 0 where the server does not say.
function Get-Sizes([string[]]$Urls) {
  $sizes = @(0) * $Urls.Count
  $nowhere = @($Urls | ForEach-Object { 'NUL' })
  Invoke-CurlEach $Urls $nowhere @('-I', '-w', '%{urlnum} %header{content-length}\n') | ForEach-Object {
    if ($_ -match '^(\d+) (\d+)$') { $sizes[[int]$Matches[1]] = [long]$Matches[2] }
  }
  return $sizes
}

function Get-FreeBytes([string]$Path) {
  return (New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($Path))).AvailableFreeSpace
}

# Unpacks one archive, and any archive inside it. Nothing is written outside
# $Folder, whatever path an entry claims.
function Expand-Pictures([string]$Zip, [string]$Folder) {
  $count = 0
  $root = [IO.Path]::GetFullPath($Folder).TrimEnd('\') + '\'
  $archive = [IO.Compression.ZipFile]::OpenRead($Zip)
  try {
    foreach ($entry in $archive.Entries) {
      if (-not $entry.Name -or $entry.FullName -match '(^|[\\/])(__MACOSX|\.DS_Store|\._)') { continue }
      $safe = $entry.FullName -replace '[<>:"|?*\x00-\x1f]', '_'
      $target = [IO.Path]::GetFullPath((Join-Path $root $safe))
      if (-not $target.StartsWith($root, 'OrdinalIgnoreCase')) {
        Write-Warning "skipped an entry that points outside its folder: $($entry.FullName)"
        continue
      }
      [void](New-Item -ItemType Directory -Force -Path (Split-Path $target))
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
      if ($target -like '*.zip') {
        $count += Expand-Pictures $target ($target -replace '(\.zip)+$', '')
        Remove-Item -LiteralPath $target
      } else { $count++ }
    }
  } finally { $archive.Dispose() }
  return $count
}

Write-Host "Reading $Index"
$pages = Get-Links (Get-PageText $Index) $Index '/?[\w-]+\.php$' |
  Where-Object { $_ -match '/en/press/' -and $_ -notmatch '/(images|downloads|pdf|logos)\.php$' }

$html = Get-Pages $pages
$seen = @{}
$without = @()
$jobs = @(foreach ($page in $html.Keys) {
  $product = [IO.Path]::GetFileNameWithoutExtension($page)
  # One page links to a .zip.zip that does not exist; the .zip does.
  $urls = @(Get-Links $html[$page] $page '\.zip$' | ForEach-Object { $_ -replace '(\.zip)+$', '.zip' })
  if (-not $urls) { $without += $product }
  foreach ($url in $urls) {
    if ($seen[$url]) { continue }
    $file = [Uri]::UnescapeDataString(([Uri]$url).Segments[-1])
    if ($Only -and -not ($Only | Where-Object { "$product $file" -like "*$_*" })) { continue }
    $seen[$url] = $true
    [pscustomobject]@{ Product = $product; File = $file; Size = [long]0; Url = $url }
  }
})
if ($without -and -not $Only) { Write-Host "No archive on these pages: $($without -join ', ')" }
if (-not $jobs) { Write-Host 'Nothing matches.'; exit 1 }

$sizes = @(Get-Sizes $jobs.Url)
for ($i = 0; $i -lt $jobs.Count; $i++) { $jobs[$i].Size = $sizes[$i] }
$total = ($jobs | Measure-Object Size -Sum).Sum
$jobs | Format-Table Product, File, @{ n = 'MB'; e = { '{0:n1}' -f ($_.Size / 1MB) }; a = 'right' } -AutoSize | Out-Host
Write-Host ('{0} archives, {1:n1} GB. {2:n1} GB free on this disk.' -f $jobs.Count, ($total / 1GB), ((Get-FreeBytes $Out) / 1GB))
if ($List) { exit 0 }

# The server gives each connection about 0.7 MB/s, so a few run side by side.
$failed = New-Object Collections.Generic.List[string]
$queue = New-Object Collections.Generic.Queue[object]
$jobs | ForEach-Object { $queue.Enqueue($_) }
$running = New-Object Collections.Generic.List[object]
$finished = 0
$skipped = 0

function Start-Download($Job) {
  $folder = Join-Path $Out $Job.Product
  $zip = Join-Path $folder $Job.File
  $run = [pscustomobject]@{ Job = $Job; Folder = $folder; Zip = $zip; Process = $null }
  [void](New-Item -ItemType Directory -Force -Path $folder)
  $have = if (Test-Path -LiteralPath $zip) { (Get-Item -LiteralPath $zip).Length } else { 0 }
  if ($Job.Size -and $have -eq $Job.Size) { return $run }
  $curl = '-s -L --fail --retry 5 --retry-all-errors -C - -o "{0}" "{1}"' -f $zip, $Job.Url
  $run.Process = Start-Process curl.exe -ArgumentList $curl -NoNewWindow -PassThru
  [void]$run.Process.Handle      # without this, ExitCode stays empty
  return $run
}

function Complete-Download($Run) {
  $job = $Run.Job
  $code = if ($Run.Process) { $Run.Process.ExitCode } else { 0 }
  if ($code -eq 22) { throw "the server does not have $($job.Url)" }
  if ($code -ne 0) { throw "download stopped (curl $code). Run the script again to continue it" }
  $count = Expand-Pictures $Run.Zip (Join-Path $Run.Folder ($job.File -replace '(\.zip)+$', ''))
  [void](New-Item -ItemType File -Force -Path "$($Run.Zip).done")
  if (-not $KeepZips) { Remove-Item -LiteralPath $Run.Zip }
  return $count
}

try {
  while ($queue.Count -or $running.Count) {
    while ($queue.Count -and $running.Count -lt $Parallel) {
      $job = $queue.Dequeue()
      if (Test-Path -LiteralPath (Join-Path (Join-Path $Out $job.Product) "$($job.File).done")) {
        $skipped++; $finished++
        continue
      }
      # An archive and its unpacked pictures are on the disk together for a while.
      $claimed = ($running | ForEach-Object { $_.Job.Size } | Measure-Object -Sum).Sum
      if ((Get-FreeBytes $Out) -lt 2.2 * ($job.Size + $claimed) + $SpareBytes) {
        Write-Warning "$($job.File) needs more free disk space, skipped"
        $failed.Add($job.File); $finished++
        continue
      }
      $running.Add((Start-Download $job))
    }
    foreach ($run in @($running | Where-Object { -not $_.Process -or $_.Process.HasExited })) {
      [void]$running.Remove($run)
      $finished++
      $label = "[$finished/$($jobs.Count)] $($run.Job.Product) / $($run.Job.File)"
      try { Write-Host "$label  $(Complete-Download $run) files" }
      catch { Write-Warning "$label  $_"; $failed.Add($run.Job.File) }
    }
    $now = @($running | ForEach-Object {
      $have = if (Test-Path -LiteralPath $_.Zip) { (Get-Item -LiteralPath $_.Zip).Length } else { 0 }
      if ($_.Job.Size) { '{0} {1:p0}' -f $_.Job.Product, ($have / $_.Job.Size) } else { $_.Job.Product }
    })
    if ($now) { Write-Progress -Activity "Downloading, $finished of $($jobs.Count) done" -Status ($now -join '   ') }
    Start-Sleep -Milliseconds 400
  }
} finally {
  # Only the downloads this script started; what they fetched so far is kept.
  $running | Where-Object { $_.Process -and -not $_.Process.HasExited } | ForEach-Object { $_.Process.Kill() }
}
if ($skipped) { Write-Host "$skipped were already done." }
Write-Host "Pictures are in $Out"
if ($failed.Count) { Write-Warning "$($failed.Count) not finished: $($failed -join ', ')"; exit 1 }
