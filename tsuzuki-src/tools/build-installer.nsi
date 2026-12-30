; ============================================================
;  Установщик Tsuzuki для Windows (NSIS 3) — в тёмной теме приложения.
;  ВАЖНО: файл в UTF-8 С BOM, иначе русский текст = «кракозябры».
;
;  Поведение:
;   - чистая установка: мастер с тёмным оформлением;
;   - если Tsuzuki уже установлен (реестр/папка) — обновление «на месте»:
;     без выбора папки, запущенное приложение закрывается;
;   - если установлен старый AniDesk — тоже обновление: ставим Tsuzuki
;     и аккуратно убираем старую установку (ярлыки, реестр, папку).
;     Данные (%APPDATA%\AniDesk) не трогаем — Tsuzuki перенесёт их сам.
; ============================================================

Unicode true
SetCompressor /SOLID lzma
SetCompressorDictSize 64
SetDatablockOptimize on

!include "LogicLib.nsh"
!include "MUI2.nsh"
!include "StrFunc.nsh"
!include "FileFunc.nsh"
${StrStr}
${StrCase}

!define APPNAME "Tsuzuki"
!define APPOLD "AniDesk"
!define APPVERSION "2.3.1"
!ifndef APPDIR
!define APPDIR "${__FILEDIR__}\..\dist\win-unpacked"
!endif
!ifndef OUTFILE
!define OUTFILE "${__FILEDIR__}\..\dist\Tsuzuki-Setup-${APPVERSION}.exe"
!endif
!ifndef ASSETS
!define ASSETS "${__FILEDIR__}\..\build\installer"
!endif

; ---------- Тема приложения ----------
!define MUI_BGCOLOR "0F1115"
!define MUI_TEXTCOLOR "E9ECF2"
!define MUI_ICON "${ASSETS}\tsuzuki.ico"
!define MUI_UNICON "${ASSETS}\tsuzuki.ico"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "${ASSETS}\header.bmp"
!define MUI_HEADERIMAGE_RIGHT
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ASSETS}\welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${ASSETS}\welcome-uninstall.bmp"

Name "${APPNAME} ${APPVERSION}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\${APPNAME}"
InstallDirRegKey HKCU "Software\${APPNAME}" "InstallDir"
RequestExecutionLevel user
BrandingText "Tsuzuki — каталог, трекер и онлайн-просмотр аниме"

VIProductVersion "2.3.1.0"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "FileDescription" "${APPNAME} Setup"
VIAddVersionKey "FileVersion" "${APPVERSION}.0"
VIAddVersionKey "ProductVersion" "${APPVERSION}"
VIAddVersionKey "LegalCopyright" "Tsuzuki"
; Release tooling checks this PE version-resource stamp before advertising handshake.
VIAddVersionKey "TsuzukiRestartProtocol" "1"

Var IsUpdate
Var OldDir
Var UpdateToken
Var UpdateRequest
Var UpdateExe
Var UpdateProcess
Var ImageName
Var WaitCount

; ---------- Определяем, ставим впервые или обновляем ----------
Function .onInit
  StrCpy $IsUpdate "0"
  StrCpy $OldDir ""
  ReadEnvStr $UpdateToken "TSUZUKI_UPDATE_TOKEN"

  ; Если папку задали вручную через /D — не переопределяем
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\${APPNAME}" 0 noDefaultDir

  ; 1) Уже установлен Tsuzuki?
  ReadRegStr $0 HKCU "Software\${APPNAME}" "InstallDir"
  ${If} $0 != ""
    ; ИСПРАВЛЕНО В 1.5.0: если в реестре остался путь от удалённой/тестовой установки,
    ; не ставим туда — возвращаемся к обычной папке в профиле пользователя.
    IfFileExists "$0\${APPNAME}.exe" 0 resetStaleDir
    StrCpy $INSTDIR $0
    StrCpy $IsUpdate "1"
    Goto dirReady
    resetStaleDir:
    StrCpy $0 ""
  ${EndIf}
  ${If} $0 == ""
    IfFileExists "$LOCALAPPDATA\Programs\${APPNAME}\${APPNAME}.exe" 0 checkOldApp
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${APPNAME}"
    StrCpy $IsUpdate "1"
  ${EndIf}
  dirReady:

  checkOldApp:
  ; 2) Остался старый AniDesk? Ставим Tsuzuki и убираем старую установку
  ReadRegStr $0 HKCU "Software\${APPOLD}" "InstallDir"
  ${If} $0 == ""
    StrCpy $0 "$LOCALAPPDATA\Programs\${APPOLD}"
  ${EndIf}
  IfFileExists "$0\${APPOLD}.exe" 0 noDefaultDir
  StrCpy $OldDir $0
  StrCpy $IsUpdate "1"

  noDefaultDir:
  ; InstallDirRegKey may have populated a non-default directory before .onInit.
  ; A stale registry path isn't an installed app. Preserve an explicit /D
  ; different from that stale value.
  ReadRegStr $0 HKCU "Software\${APPNAME}" "InstallDir"
  StrCmp $0 $INSTDIR 0 +3
  IfFileExists "$INSTDIR\${APPNAME}.exe" +2
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${APPNAME}"
  IfFileExists "$INSTDIR\${APPNAME}.exe" 0 +2
  StrCpy $IsUpdate "1"
FunctionEnd

Function WelcomePre
  ${If} $IsUpdate == "1"
    Abort
  ${EndIf}
FunctionEnd

Function DirPre
  ${If} $IsUpdate == "1"
    Abort
  ${EndIf}
FunctionEnd

; ---------- Подготовка и штатное завершение приложения ----------
; Старые версии передавали только /S и завершали Electron через 800 мс.
; Они тоже поддержаны: ждём выхода, но не убиваем процессы принудительно.
Function WaitForImage
  Pop $ImageName
  StrCpy $WaitCount "0"
  waitLoop:
  nsExec::ExecToStack /TIMEOUT=5000 '"$SYSDIR\tasklist.exe" /FI "IMAGENAME eq $ImageName" /FO CSV /NH'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 waitFailed
  ${StrCase} $1 $1 "L"
  ${StrCase} $2 '"$ImageName"' "L"
  ${StrStr} $2 $1 $2
  StrCmp $2 "" waitDone
  IfSilent waitSilent
  StrCmp $WaitCount "0" 0 waitSilent
  MessageBox MB_RETRYCANCEL|MB_ICONINFORMATION "Закрой $ImageName, в том числе в области уведомлений, и нажми «Повторить»." IDRETRY waitSilent
  SetErrorLevel 1
  Abort
  waitSilent:
  IntOp $WaitCount $WaitCount + 1
  IntCmp $WaitCount 30 waitFailed 0 waitFailed
  Sleep 1000
  Goto waitLoop
  waitFailed:
  SetErrorLevel 1
  StrCmp $UpdateToken "" waitErrorDialog
  StrCmp $UpdateRequest "" waitAbort
  IfFileExists "$UpdateRequest\request" waitAbort waitErrorDialog
  waitErrorDialog:
  MessageBox MB_OK|MB_ICONEXCLAMATION "Установка остановлена: приложение не завершилось или не удалось проверить запущенные процессы."
  waitAbort:
  Abort
  waitDone:
FunctionEnd

; Electron создаёт случайный каталог с request и остаётся запущенным,
; пока установщик не проверит место установки и не распакует нагрузку.
Function PrepareUpdateHandoff
  ReadEnvStr $UpdateToken "TSUZUKI_UPDATE_TOKEN"
  StrCmp $UpdateToken "" handoffDone
  ; Маркер предназначен только для явного обновления из приложения.
  IfSilent 0 handoffFailed
  StrLen $0 $UpdateToken
  StrCmp $0 "32" 0 handoffFailed
  StrCpy $0 0
  tokenLoop:
  StrCpy $1 $UpdateToken 1 $0
  ${StrStr} $2 "0123456789abcdef" $1
  StrCmp $2 "" handoffFailed
  IntOp $0 $0 + 1
  IntCmp $0 32 tokenDone tokenLoop handoffFailed
  tokenDone:
  StrCpy $UpdateRequest "$TEMP\Tsuzuki-Update-$UpdateToken"
  ReadEnvStr $UpdateExe "TSUZUKI_UPDATE_EXE"
  StrCmp $UpdateExe "" handoffFailed
  GetFullPathName $0 "$INSTDIR\${APPNAME}.exe"
  GetFullPathName $1 "$UpdateExe"
  StrCmp $0 $1 0 handoffFailed
  IfFileExists "$INSTDIR\${APPNAME}.exe" 0 handoffFailed
  ReadEnvStr $0 "TSUZUKI_UPDATE_PID"
  ; Только ожидание завершения конкретного PID; не посылаем TerminateProcess.
  System::Call 'kernel32::OpenProcess(i 0x00100000, i 0, i r0) p .r1'
  StrCmp $1 "0" handoffFailed
  StrCpy $UpdateProcess $1
  ClearErrors
  FileOpen $2 "$UpdateRequest\request" r
  IfErrors handoffFailed
  FileRead $2 $0
  FileClose $2
  StrCmp $0 $UpdateToken 0 handoffFailed
  ClearErrors
  FileOpen $2 "$UpdateRequest\ready" w
  IfErrors handoffFailed
  FileWrite $2 $UpdateToken
  FileClose $2
  IfErrors handoffFailed
  System::Call 'kernel32::WaitForSingleObject(p $UpdateProcess, i 30000) i .r0'
  System::Call 'kernel32::CloseHandle(p $UpdateProcess)'
  StrCpy $UpdateProcess ""
  Push $0
  Delete "$UpdateRequest\request"
  Delete "$UpdateRequest\ready"
  RMDir "$UpdateRequest"
  Pop $0
  StrCmp $0 "0" handoffDone
  handoffFailed:
  StrCmp $UpdateProcess "" +2
  System::Call 'kernel32::CloseHandle(p $UpdateProcess)'
  SetErrorLevel 1
  Abort
  handoffDone:
FunctionEnd

; ---------- Убираем старую установку AniDesk после копирования файлов ----------
Function RemoveOldAniDesk
  ${If} $OldDir == ""
    Return
  ${EndIf}
  Delete "$DESKTOP\${APPOLD}.lnk"
  Delete "$SMPROGRAMS\${APPOLD}\${APPOLD}.lnk"
  Delete "$SMPROGRAMS\${APPOLD}\Удалить ${APPOLD}.lnk"
  RMDir "$SMPROGRAMS\${APPOLD}"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPOLD}"
  DeleteRegKey HKCU "Software\${APPOLD}"
  ; удаляем только папку самой программы (данные лежат в %APPDATA% и не трогаются)
  RMDir /r "$OldDir"
FunctionEnd

!define MUI_ABORTWARNING
; После успешной тихой установки (автообновление) запускаем именно
; установленную новую версию. При Abort/ошибке этот callback не срабатывает.
Function LaunchInstalled
  ; RequestExecutionLevel user is asInvoker. If someone explicitly invoked
  ; Setup as administrator, don't inherit that elevation into Tsuzuki.
  ; TOKEN_ELEVATION (20), TOKEN_QUERY (0x8); fail closed if inspection fails.
  System::Call 'advapi32::OpenProcessToken(p -1, i 0x8, *p .r0) i .r1'
  StrCmp $1 "0" launchManual
  System::Call 'advapi32::GetTokenInformation(p r0, i 20, *i .r2, i 4, *i .r3) i .r1'
  System::Call 'kernel32::CloseHandle(p r0)'
  StrCmp $1 "0" launchManual
  StrCmp $2 "0" 0 launchManual
  SetOutPath "$INSTDIR"
  IfFileExists "$INSTDIR\${APPNAME}.exe" 0 launchFailed
  ; The one-time handoff must not leak into child processes of the new app.
  System::Call 'kernel32::SetEnvironmentVariableW(w "TSUZUKI_UPDATE_TOKEN", p 0)'
  System::Call 'kernel32::SetEnvironmentVariableW(w "TSUZUKI_UPDATE_PID", p 0)'
  System::Call 'kernel32::SetEnvironmentVariableW(w "TSUZUKI_UPDATE_EXE", p 0)'
  ClearErrors
  Exec '"$INSTDIR\${APPNAME}.exe"'
  IfErrors launchFailed
  Return
  launchManual:
  MessageBox MB_OK|MB_ICONINFORMATION "Установка завершена. Открой Tsuzuki из меню «Пуск», чтобы приложение работало с обычными правами."
  Return
  launchFailed:
  MessageBox MB_OK|MB_ICONEXCLAMATION "Установка завершена, но не удалось открыть Tsuzuki. Запусти его из меню «Пуск»."
FunctionEnd

Function .onInstSuccess
  ${If} ${Silent}
    ; Existing releases send just /S, including updates from portable folders.
    Call LaunchInstalled
  ${EndIf}
FunctionEnd
!define MUI_WELCOMEPAGE_TITLE "Установка Tsuzuki"
!define MUI_WELCOMEPAGE_TEXT "Tsuzuki — каталог и трекер аниме с онлайн-просмотром.$\r$\n$\r$\nМастер установит приложение в профиль пользователя, создаст ярлыки на рабочем столе и в меню «Пуск». Права администратора не нужны.$\r$\n$\r$\nЕсли Tsuzuki уже установлен, мастер просто обновит его и сохранит все данные."
!define MUI_FINISHPAGE_TITLE "Tsuzuki установлен"
!define MUI_FINISHPAGE_TEXT "Приложение готово к работе.$\r$\n$\r$\nПри первом запуске Tsuzuki сам перенесёт список и настройки из старой версии (AniDesk), если она была установлена. Данные хранятся в %APPDATA%\Tsuzuki."
; При ручном обновлении пользователь может сразу открыть приложение.
; Встроенный MUI callback учитывает явно снятую галочку.
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchInstalled
!define MUI_FINISHPAGE_RUN_TEXT "Запустить Tsuzuki"
!define MUI_PAGE_CUSTOMFUNCTION_PRE WelcomePre
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_PRE DirPre
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Russian"
!insertmacro MUI_LANGUAGE "English"

Section "${APPNAME} (обязательно)" SecMain
  SectionIn RO
  ; Сначала полностью распаковываем установщик в собственный временный
  ; каталог. При сбое распаковки/проверки текущая версия ещё работает.
  InitPluginsDir
  SetOutPath "$PLUGINSDIR\payload"
  SetOverwrite try
  ClearErrors
  File /r "${APPDIR}\*"
  IfErrors installFailed
  IfFileExists "$PLUGINSDIR\payload\${APPNAME}.exe" 0 installFailed

  ; Проверяем, доступна ли папка установки для текущего пользователя.
  ClearErrors
  CreateDirectory "$INSTDIR"
  IfErrors installFailed
  GetTempFileName $0 "$INSTDIR"
  IfErrors installFailed
  Delete "$0"
  IfErrors installFailed
  ClearErrors
  ${GetSize} "$PLUGINSDIR\payload" "/S=0M /G=1" $0 $1 $2
  IfErrors installFailed
  IntOp $0 $0 + 16
  ${GetRoot} "$INSTDIR" $1
  ${DriveSpace} "$1" "/D=F /S=M" $2
  IfErrors installFailed
  IntCmp $2 $0 diskReady installFailed diskReady
  diskReady:

  ; Старое приложение проверяем до передачи команды завершения Tsuzuki.
  StrCmp $OldDir "" +3
  Push "${APPOLD}.exe"
  Call WaitForImage
  Call PrepareUpdateHandoff
  Push "${APPNAME}.exe"
  Call WaitForImage

  ; Новый EXE запускается только после успешного копирования и записи
  ; деинсталлятора. Не запускаем старую/частично установленную версию.
  ClearErrors
  SetOutPath "$INSTDIR"
  CopyFiles /SILENT "$PLUGINSDIR\payload\*.*" "$INSTDIR"
  IfErrors installFailed
  IfFileExists "$INSTDIR\${APPNAME}.exe" 0 installFailed

  ClearErrors
  WriteUninstaller "$INSTDIR\uninstall.exe"
  IfErrors installFailed

  CreateShortCut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\${APPNAME}.exe"
  CreateDirectory "$SMPROGRAMS\${APPNAME}"
  CreateShortCut "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk" "$INSTDIR\${APPNAME}.exe"
  CreateShortCut "$SMPROGRAMS\${APPNAME}\Удалить ${APPNAME}.lnk" "$INSTDIR\uninstall.exe"

  ClearErrors
  WriteRegStr HKCU "Software\${APPNAME}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPNAME}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPNAME}" "DisplayVersion" "${APPVERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPNAME}" "Publisher" "Tsuzuki"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPNAME}" "DisplayIcon" "$INSTDIR\${APPNAME}.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPNAME}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPNAME}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPNAME}" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPNAME}" "NoRepair" 1
  IfErrors installFailed

  Call RemoveOldAniDesk
  Goto installDone
  installFailed:
  SetErrorLevel 1
  ; If Electron is still in preparation it receives the failure by IPC.
  ; Once it has exited (or for a legacy installer), give a visible error.
  StrCmp $UpdateToken "" installErrorDialog
  StrCmp $UpdateRequest "" installAbort
  IfFileExists "$UpdateRequest\request" installAbort installErrorDialog
  installErrorDialog:
  MessageBox MB_OK|MB_ICONEXCLAMATION "Не удалось установить Tsuzuki. Новая версия не запущена."
  installAbort:
  Abort
  installDone:
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\${APPNAME}.lnk"
  Delete "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk"
  Delete "$SMPROGRAMS\${APPNAME}\Удалить ${APPNAME}.lnk"
  RMDir "$SMPROGRAMS\${APPNAME}"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPNAME}"
  DeleteRegKey HKCU "Software\${APPNAME}"
  RMDir /r "$INSTDIR"
SectionEnd
