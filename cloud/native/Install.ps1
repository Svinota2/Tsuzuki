param([Parameter(Mandatory=$true)][string]$SourceRoot)
$ErrorActionPreference='Stop'
$dist=Join-Path (Split-Path $PSScriptRoot) 'dist'
$config=[IO.File]::ReadAllText((Join-Path $dist 'cloud-config.js'))
if($config -notmatch 'sb_publishable_[A-Za-z0-9_-]+'){throw 'Configure the Supabase project first.'}
$utf8=[Text.UTF8Encoding]::new($false)
$folders=@('tsuzuki-src/src/renderer','tsuzuki-phone-src/app/src/main/assets/www','tsuzuki-tv-src/app/src/main/assets/www')
foreach($part in $folders){
  $folder=Join-Path $SourceRoot $part
  $views=Join-Path $folder 'views'
  $appPath=Join-Path $folder 'app.js'
  $settingsPath=Join-Path $views 'settings.js'
  $libraryPath=Join-Path $views 'library.js'
  $cssPath=Join-Path $folder 'styles/app.css'
  $app=[IO.File]::ReadAllText($appPath)
  $settings=[IO.File]::ReadAllText($settingsPath)
  $anchor='const ROUTES = {'
  $menu='<div class="settings">'
  if(!$app.Contains($anchor) -or !$settings.Contains($menu)){throw "Unsupported renderer: $part"}
  Copy-Item (Join-Path $PSScriptRoot 'account.js') (Join-Path $views 'account.js')
  Copy-Item (Join-Path $dist 'cloud-api.js'),(Join-Path $dist 'cloud-config.js'),(Join-Path $dist 'auth-form.js') -Destination $views
  if(!$app.Contains("import * as account from './views/account.js'")){
    $app=$app.Replace($anchor,"import * as account from './views/account.js';`n`n$anchor`n  account,")
    [IO.File]::WriteAllText($appPath,$app,$utf8)
  }
  if(!$settings.Contains('href="#/account"')){
    $settings=$settings.Replace($menu,$menu+[Environment]::NewLine+'          <div class="box"><h3>Аккаунт Tsuzuki</h3><a class="btn" href="#/account">Общая библиотека и вход</a></div>')
    [IO.File]::WriteAllText($settingsPath,$settings,$utf8)
  }
  $library=[IO.File]::ReadAllText($libraryPath)
  $library=$library.Replace('<h1 class="page-title">Моя библиотека</h1>','<div class="page-head"><h1 class="page-title">Моя библиотека</h1><a class="btn btn-sm" href="#/account">Облачная библиотека</a></div>')
  $library=$library.Replace('const candidates = status === ''all'' ? all : store.listEntries(status);','const candidates = items;')
  if(!$library.Contains('const { selectionStart, selectionEnd }')){
    $library=$library.Replace("        filterText = e.target.value;","        const { selectionStart, selectionEnd } = e.target;`n        filterText = e.target.value;")
  }
  $library=$library.Replace('again.setSelectionRange(filterText.length, filterText.length);','again.setSelectionRange(selectionStart, selectionEnd);')
  $library=$library.Replace('id="filter" placeholder=', 'id="filter" aria-label="Поиск в библиотеке" placeholder=')
  $library=$library.Replace('Список пуст — добавь тайтлы в библиотеку','В этом списке нет подходящих тайтлов')
  [IO.File]::WriteAllText($libraryPath,$library,$utf8)
  $css=[IO.File]::ReadAllText($cssPath)
  if(!$css.Contains('.tsuzuki-auth {')){
    $css += [Environment]::NewLine + @'
.tsuzuki-auth { display: grid; gap: 12px; width: min(100%, 440px); }
.tsuzuki-auth label { display: grid; gap: 5px; }
.tsuzuki-auth button { justify-self: start; }
.tsuzuki-auth button[type=submit] { background: var(--accent); color: var(--accent-text); }
'@
    [IO.File]::WriteAllText($cssPath,$css,$utf8)
  }
}
$main=Join-Path $SourceRoot 'tsuzuki-src/src/main/main.js'
$text=[IO.File]::ReadAllText($main)
$withoutHomeTrust=[regex]::Replace($text,"^require\('\./home-trust\.cjs'\);\r?\n",'')
if($withoutHomeTrust -ne $text){[IO.File]::WriteAllText($main,$withoutHomeTrust,$utf8)}
foreach($part in @('tsuzuki-phone-src','tsuzuki-tv-src')){
  $manifest=Join-Path $SourceRoot ($part+'/app/src/main/AndroidManifest.xml')
  $text=[IO.File]::ReadAllText($manifest)
  $withoutHomeTrust=$text.Replace('android:networkSecurityConfig="@xml/account_network" ','')
  if($withoutHomeTrust -ne $text){[IO.File]::WriteAllText($manifest,$withoutHomeTrust,$utf8)}
}
