param(
  [Parameter(Mandatory=$true)][string]$DesktopSource,
  [Parameter(Mandatory=$true)][string]$OriginalZip,
  [Parameter(Mandatory=$true)][string]$OutputZip
)
$ErrorActionPreference='Stop'
$build=Join-Path $env:TEMP ('tsuzuki-win-'+[guid]::NewGuid())
[IO.Directory]::CreateDirectory($build) | Out-Null
$old=Join-Path $build 'old.asar'
$new=Join-Path $build 'new.asar'
$content=Join-Path $build 'app'
$cli=Join-Path $DesktopSource 'node_modules/.bin/asar.cmd'
$zip=[IO.Compression.ZipFile]::OpenRead($OriginalZip)
try {[IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry('resources/app.asar'),$old)}
finally {$zip.Dispose()}
& $cli extract $old $content
if($LASTEXITCODE){throw 'Cannot extract application'}
foreach($file in @('src/main/main.js','src/renderer/app.js','src/renderer/views/settings.js','src/renderer/views/account.js','src/renderer/views/cloud-api.js','src/renderer/views/cloud-config.js','src/renderer/views/auth-form.js','src/renderer/store.js','src/renderer/styles/app.css','src/renderer/views/library.js')){
  Copy-Item (Join-Path $DesktopSource $file) (Join-Path $content $file)
}
$main=[IO.File]::ReadAllText((Join-Path $content 'src/main/main.js'))
if($main.Contains('home-trust.cjs')){throw 'Home certificate is still active'}
& $cli pack $content $new
if($LASTEXITCODE){throw 'Cannot pack application'}
$staged=Join-Path $build 'Tsuzuki-Windows.zip'
[IO.File]::Copy($OriginalZip,$staged)
$zip=[IO.Compression.ZipFile]::Open($staged,'Update')
try {
  $zip.GetEntry('resources/app.asar').Delete()
  $null=[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$new,'resources/app.asar','Optimal')
} finally {$zip.Dispose()}
[IO.File]::Copy($staged,$OutputZip,$true)
