param(
  [Parameter(Mandatory=$true)][string]$DesktopSource,
  [Parameter(Mandatory=$true)][string]$OriginalTar,
  [Parameter(Mandatory=$true)][string]$OutputDirectory
)
$ErrorActionPreference='Stop'
$build=Join-Path $env:TEMP ('tsuzuki-linux-'+[guid]::NewGuid())
$linux=[IO.Directory]::CreateDirectory((Join-Path $build 'linux')).FullName
& tar -xzf $OriginalTar -C $linux
if($LASTEXITCODE){throw 'Cannot extract original release'}
$asar=(Get-ChildItem -LiteralPath $linux -Recurse -Filter app.asar | Select-Object -First 1).FullName
if(!$asar){throw 'Cannot find app.asar in original release'}
$appDir=Split-Path (Split-Path $asar)
$content=Join-Path $build 'app'
$cli=Join-Path $DesktopSource 'node_modules/.bin/asar.cmd'
& $cli extract $asar $content
if($LASTEXITCODE){throw 'Cannot extract application'}
foreach($file in @('src/main/main.js','src/renderer/app.js','src/renderer/views/settings.js','src/renderer/views/account.js','src/renderer/views/cloud-api.js','src/renderer/views/cloud-config.js','src/renderer/views/auth-form.js','src/renderer/store.js','src/renderer/styles/app.css','src/renderer/views/library.js')){
  Copy-Item (Join-Path $DesktopSource $file) (Join-Path $content $file)
}
& $cli pack $content $asar
if($LASTEXITCODE){throw 'Cannot repack application'}
$tar=Join-Path $build 'Tsuzuki-Linux-x64.tar.gz'
$deb=Join-Path $build 'Tsuzuki-Linux-amd64.deb'
$PackageTools=Join-Path $PSScriptRoot 'linux'
$env:TSUZUKI_PACKAGE_ICON=Join-Path $DesktopSource 'build/icon.png'
node (Join-Path $PackageTools 'build-tar.mjs') $appDir $tar
if($LASTEXITCODE){throw 'Cannot build tar distribution'}
node (Join-Path $PackageTools 'build-deb.mjs') $appDir $deb '1.9.0+cloud3'
if($LASTEXITCODE){throw 'Cannot build Debian distribution'}
Copy-Item $tar,$deb -Destination $OutputDirectory

