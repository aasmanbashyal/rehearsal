param(
  [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{64}$')][string] $ArchiveSha256,
  [string] $ArchivePath,
  [string] $MakeAppxPath,
  [string] $MakePriPath
)

$ErrorActionPreference = 'Stop'

function Write-AppListIcons([string] $Source, [string] $Destination) {
  Add-Type -AssemblyName System.Drawing
  $artwork = [Drawing.Bitmap]::new($Source)
  try {
    # The icon includes its own rounded background for both Windows themes.
    $variants = '', '_altform-unplated', '_altform-lightunplated'
    foreach ($size in 16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256) {
      $icon = [Drawing.Bitmap]::new($size, $size)
      try {
        $graphics = [Drawing.Graphics]::FromImage($icon)
        try {
          $graphics.CompositingMode = [Drawing.Drawing2D.CompositingMode]::SourceCopy
          $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
          $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::Half
          $graphics.DrawImage($artwork, [Drawing.Rectangle]::new(0, 0, $size, $size),
            0, 0, $artwork.Width, $artwork.Height, [Drawing.GraphicsUnit]::Pixel)
        } finally {
          $graphics.Dispose()
        }
        foreach ($variant in $variants) {
          $path = Join-Path $Destination "Square44x44Logo.targetsize-${size}${variant}.png"
          $icon.Save($path, [Drawing.Imaging.ImageFormat]::Png)
        }
      } finally {
        $icon.Dispose()
      }
    }
  } finally {
    $artwork.Dispose()
  }
}

$repo = Split-Path -Parent $PSScriptRoot
$release = (Get-Content -Raw -LiteralPath (Join-Path $repo 'package.json') | ConvertFrom-Json).version
$dist = Join-Path $repo "dist/microsoft-store/v$release"
if (-not $ArchivePath) {
  $ArchivePath = Join-Path $repo "dist/release-v$release/Rehearsal-windows-x64-standalone.zip"
}
if ((Get-FileHash -LiteralPath $ArchivePath -Algorithm SHA256).Hash -ne $ArchiveSha256) {
  throw 'The standalone ZIP does not match the release SHA-256.'
}
if (-not $MakeAppxPath) {
  $sdk = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10/bin'
  $MakeAppxPath = Get-ChildItem -Path "$sdk/*/x64/makeappx.exe" -File |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending |
    Select-Object -First 1 -ExpandProperty FullName
}
if (-not $MakeAppxPath) { throw 'Install the Windows SDK or specify -MakeAppxPath.' }
if (-not $MakePriPath) {
  $MakePriPath = Join-Path (Split-Path -Parent (Get-Command $MakeAppxPath).Source) 'makepri.exe'
}
if (-not (Test-Path -LiteralPath $MakePriPath -PathType Leaf)) {
  throw 'Install MakePri from the Windows SDK or specify -MakePriPath.'
}

$assets = Join-Path $PSScriptRoot 'msix'
[xml]$manifest = Get-Content -Raw -LiteralPath (Join-Path $assets 'AppxManifest.xml')
$appVersion = [version]$release
# Offset the app major by one because the Store reserves zero.
$storeVersion = '{0}.{1}.{2}.0' -f ($appVersion.Major + 1), $appVersion.Minor, $appVersion.Build
$manifest.Package.Identity.SetAttribute('Version', $storeVersion)
$output = Join-Path $dist "Rehearsal-$storeVersion-x64.msix"
$stage = [IO.Directory]::CreateDirectory((Join-Path $dist ('.build-' + [guid]::NewGuid()))).FullName
try {
  Expand-Archive -LiteralPath $ArchivePath -DestinationPath (Join-Path $stage 'zip')
  $payload = Join-Path $stage 'payload'
  [void][IO.Directory]::CreateDirectory((Join-Path $payload 'resources'))
  foreach ($file in 'Rehearsal.exe', 'msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'resources/Third-party.md') {
    Copy-Item -LiteralPath (Join-Path "$stage/zip/Rehearsal" $file) -Destination (Join-Path $payload $file)
  }
  $payloadAssets = [IO.Directory]::CreateDirectory((Join-Path $payload 'Assets')).FullName
  foreach ($logo in 'StoreLogo.png', 'Square150x150Logo.png', 'Square44x44Logo.png') {
    Copy-Item -LiteralPath (Join-Path "$assets/Assets" $logo) -Destination $payloadAssets
  }
  Write-AppListIcons (Join-Path $assets 'Assets/Square44x44Logo.targetsize-256.png') $payloadAssets

  $manifestPath = Join-Path $payload 'AppxManifest.xml'
  $manifest.Save($manifestPath)
  $priConfig = Join-Path $stage 'priconfig.xml'
  & $MakePriPath createconfig /cf $priConfig /dq en-US
  if ($LASTEXITCODE -ne 0) { throw "MakePri createconfig exited with code $LASTEXITCODE." }
  $resourceIndex = Join-Path $payload 'resources.pri'
  & $MakePriPath new /pr $payload /cf $priConfig /mn $manifestPath /of $resourceIndex
  if ($LASTEXITCODE -ne 0) { throw "MakePri new exited with code $LASTEXITCODE." }

  $package = Join-Path $stage 'release.msix'
  & $MakeAppxPath pack /d $payload /p $package /h SHA256
  if ($LASTEXITCODE -ne 0) { throw "MakeAppx pack exited with code $LASTEXITCODE." }
  Move-Item -LiteralPath $package -Destination $output -Force
  Get-FileHash -LiteralPath $output -Algorithm SHA256
} finally {
  $resolved = (Resolve-Path -LiteralPath $stage).Path
  if ((Split-Path -Parent $resolved) -ne (Resolve-Path -LiteralPath $dist).Path) {
    throw 'Unexpected MSIX staging directory.'
  }
  Remove-Item -LiteralPath $resolved -Recurse -Force
}
