; GitGUI 自定义 NSIS 安装程序：极简白底桌面风格，随包 HarmonyOS Sans SC 字体
Unicode true
!pragma warning disable 8000
!addplugindir /x86-unicode "${BUILD_RESOURCES_DIR}\plugins"
!addincludedir "${BUILD_RESOURCES_DIR}\nsis"
!addincludedir "${BUILD_RESOURCES_DIR}\nsis\include"
!addincludedir "${BUILD_RESOURCES_DIR}\nsis\lang"
!ifndef VERSION
  !define VERSION "0.3.0"
!endif
!ifndef APP_64
  !error "缺少 APP_64 定义"
!endif
!define APP_ID "com.gitgui.app"
!define APP_GUID "15b2d2ec-b643-54f0-b1b3-24ce9b3a89a5"
!define UNINSTALL_APP_KEY "${APP_GUID}"
!define INSTALL_REGISTRY_KEY "Software\15b2d2ec-b643-54f0-b1b3-24ce9b3a89a5"
!define UNINSTALL_REGISTRY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\15b2d2ec-b643-54f0-b1b3-24ce9b3a89a5"
!define PRODUCT_NAME "GitGUI"
!define PRODUCT_FILENAME "GitGUI"
!define APP_FILENAME "GitGUI"
!define APP_DESCRIPTION "轻量级 Git 客户端"
!define SHORTCUT_NAME "GitGUI"
!define UNINSTALL_DISPLAY_NAME "GitGUI ${VERSION}"
!define COMPRESSION_METHOD "7z"
!define MUI_ICON "${BUILD_RESOURCES_DIR}\icon.ico"
!define MUI_UNICON "${BUILD_RESOURCES_DIR}\icon.ico"
!define UNINSTALLER_ICON "${BUILD_RESOURCES_DIR}\icon.ico"
!define INSTALL_MODE_PER_ALL_USERS
!define INSTALL_MODE_PER_ALL_USERS_REQUIRED
!define MULTIUSER_EXECUTIONLEVEL Highest
!define MULTIUSER_INSTALLMODE_ALLOW_ELEVATION
!include "StdUtils.nsh"
!include "lang.nsh"
!macro _isUpdated _a _b _t _f
  ${StdUtils.TestParameter} $R9 "updated"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isUpdated `"" isUpdated ""`
!macro _isForceRun _a _b _t _f
  ${StdUtils.TestParameter} $R9 "force-run"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isForceRun `"" isForceRun ""`
!macro _isKeepShortcuts _a _b _t _f
  ${StdUtils.TestParameter} $R9 "keep-shortcuts"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isKeepShortcuts `"" isKeepShortcuts ""`
!macro _isNoDesktopShortcut _a _b _t _f
  ${StdUtils.TestParameter} $R9 "no-desktop-shortcut"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isNoDesktopShortcut `"" isNoDesktopShortcut ""`
!macro _isDeleteAppData _a _b _t _f
  ${StdUtils.TestParameter} $R9 "delete-app-data"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isDeleteAppData `"" isDeleteAppData ""`
ManifestDPIAware true
Caption "GitGUI 安装"
UninstallCaption "卸载 GitGUI"
Icon "${MUI_ICON}"
UninstallIcon "${MUI_UNICON}"
SetCompressor /SOLID lzma
SetCompressorDictSize 64
!ifndef OUT_FILE
  !define OUT_FILE "${BUILD_RESOURCES_DIR}\installer.exe"
!endif
OutFile "${OUT_FILE}"

; 自绘页面自己控制标题栏文字，去掉 NSIS 自动追加的 Installing / Completed 状态后缀
LangString ^InstallingSubCaption 1033 ": 正在安装"
LangString ^CompletedSubCaption 1033 ": 安装完成"

Var newStartMenuLink
Var oldStartMenuLink
Var newDesktopLink
Var oldDesktopLink
Var oldShortcutName
Var oldMenuDirectory
Var appExe
Var launchLink
Var keepShortcuts
Var installFailed
Var installError
Var appCloseRetries
Var appCloseConfirmed

!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "WinMessages.nsh"
!include "nsDialogs.nsh"
!include "common.nsh"
!include "${BUILD_RESOURCES_DIR}\nsis\multiUser.nsh"
!include "allowOnlyOneInstallerInstance.nsh"

RequestExecutionLevel user
AutoCloseWindow false

!include "installUtil.nsh"
!include "installer.nsh"

; ---------- 页面与窗口状态 ----------
Var dlgPage
Var dpi
Var cw
Var ch
Var frameW
Var frameH
Var tmp
Var hBg
Var hPath
Var hBtnChange
Var hBtnInstall
Var hBtnCancel
Var hBtnCheck
Var hBtnDone
Var hImgTmp
Var chosenDir
Var launchChecked
Var autoInstall
Var fontsLoaded
Var hProgFill
Var hProgPct
Var progPct
Var progX
Var progY
Var progW
Var progH

!macro SCALE OUT VAL
  IntOp $tmp ${VAL} * $dpi
  IntOp ${OUT} $tmp / 96
!macroend

!macro SET_POS HWND X Y W H
  !insertmacro SCALE $R6 ${X}
  !insertmacro SCALE $R7 ${Y}
  !insertmacro SCALE $R8 ${W}
  !insertmacro SCALE $R9 ${H}
  System::Call 'user32::SetWindowPos(p ${HWND}, p 0, i $R6, i $R7, i $R8, i $R9, i 0x14)i'
!macroend

; 通过 nsDialogs 创建位图控件（带点击回调能力），并按 DPI 缩放加载
!macro ADD_BMP OUT FILE X Y W H
  ${NSD_CreateBitmap} 0 0 100% 100% ""
  Pop ${OUT}
  !insertmacro SET_POS ${OUT} ${X} ${Y} ${W} ${H}
  ${NSD_SetStretchedImage} ${OUT} "$PLUGINSDIR\${FILE}" $hImgTmp
!macroend

; instfiles 原生页没有 nsDialogs 上下文，使用原生静态控件绘制背景
!macro ADD_BMP_RAW OUT FILE X Y W H
  !insertmacro SCALE $R6 ${X}
  !insertmacro SCALE $R7 ${Y}
  !insertmacro SCALE $R8 ${W}
  !insertmacro SCALE $R9 ${H}
  System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\${FILE}", i 0, i $R8, i $R9, i 0x10)p.r1'
  System::Call 'user32::CreateWindowExW(i 0, w "Static", w "", i 0x5400000E, i $R6, i $R7, i $R8, i $R9, p $dlgPage, p 0, p 0, p 0)p.r2'
  StrCpy ${OUT} $2
  System::Call 'user32::SendMessageW(p $2, i 0x172, i 0, p r1)i'
!macroend

!macro LOAD_FONT_BODY
  InitPluginsDir
  File /oname=$PLUGINSDIR\HarmonyOS-Sans-SC-Regular.ttf "${BUILD_RESOURCES_DIR}\fonts\HarmonyOS-Sans-SC-Regular.ttf"
  File /oname=$PLUGINSDIR\HarmonyOS-Sans-SC-Medium.ttf "${BUILD_RESOURCES_DIR}\fonts\HarmonyOS-Sans-SC-Medium.ttf"
  System::Call 'gdi32::AddFontResourceExW(w "$PLUGINSDIR\HarmonyOS-Sans-SC-Regular.ttf", i 0x10, p 0)i'
  System::Call 'gdi32::AddFontResourceExW(w "$PLUGINSDIR\HarmonyOS-Sans-SC-Medium.ttf", i 0x10, p 0)i'
!macroend

; 仅在首次展示安装相关页面时加载字体；Bold 推迟到点击“更改位置”时（picker 自己读取字体文件）
Function LoadFonts
  ${If} $fontsLoaded == "1"
    Return
  ${EndIf}
  StrCpy $fontsLoaded "1"
  !insertmacro LOAD_FONT_BODY
FunctionEnd

!macro initMultiUserCustom
  StrCpy $installMode all
  SetShellVarContext all
  ReadRegStr $perMachineInstallationFolder HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $perMachineInstallationFolder != ""
  ${AndIf} ${FileExists} "$perMachineInstallationFolder\${APP_EXECUTABLE_FILENAME}"
    StrCpy $INSTDIR $perMachineInstallationFolder
  ${Else}
    StrCpy $INSTDIR "$PROGRAMFILES64\${APP_FILENAME}"
  ${EndIf}
  !insertmacro GetDParameter $R0
  ${If} $R0 != ""
    StrCpy $INSTDIR $R0
  ${EndIf}
!macroend

Function .onInit
  SetOutPath $INSTDIR
  ${LogSet} on
  Call InitVisualStyle

  ; 内外层实例统一 64 位注册表视图，避免安装信息落到 WOW6432Node 导致卸载找不到安装目录
  !insertmacro check64BitAndSetRegView
  ${IfNot} ${UAC_IsInnerInstance}
    Delete "$TEMP\GitGUI-setup-state.ini"
    !insertmacro ALLOW_ONLY_ONE_INSTALLER_INSTANCE
  ${EndIf}

  !insertmacro initMultiUserCustom

  ${If} ${Silent}
    Call DoInstall
    ${If} $installFailed == "1"
      SetErrorLevel 2
    ${Else}
      SetErrorLevel 0
    ${EndIf}
    Quit
  ${EndIf}

  StrCpy $autoInstall "0"
  ${If} ${UAC_IsInnerInstance}
  ${AndIf} ${UAC_IsAdmin}
    ReadINIStr $0 "$TEMP\GitGUI-setup-state.ini" state mode
    ReadINIStr $1 "$TEMP\GitGUI-setup-state.ini" state dir
    ${If} $0 == "all"
      StrCpy $installMode all
      SetShellVarContext all
      StrCpy $INSTDIR $1
      StrCpy $autoInstall "1"
      Delete "$TEMP\GitGUI-setup-state.ini"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function InitVisualStyle
  InitPluginsDir
  File /oname=$PLUGINSDIR\GitGUI.manifest "${BUILD_RESOURCES_DIR}\installer.manifest"
  System::Alloc 32
  Pop $0
  System::Call '*$0(i 32, i 0, w "$PLUGINSDIR\GitGUI.manifest", i 0, i 0, i 0, i 0, i 0, i 0)'
  System::Call 'kernel32::CreateActCtxW(p $0)p.r1'
  System::Call 'kernel32::ActivateActCtx(p r1, *p .r2)i'
FunctionEnd

!macro MEASURE_WINDOW_BODY
  System::Call 'user32::GetDC(p 0)p.r0'
  System::Call 'gdi32::GetDeviceCaps(p r0, i 88)i.r1'
  System::Call 'user32::ReleaseDC(p 0, p r0)'
  StrCpy $dpi $1

  System::Call 'user32::GetWindowRect(p $HWNDPARENT, @r0)i'
  System::Call '*$0(i .r1, i .r2, i .r3, i .r4)'
  IntOp $R1 $3 - $1
  IntOp $R2 $4 - $2
  System::Call 'user32::GetClientRect(p $HWNDPARENT, @r0)i'
  System::Call '*$0(i .r1, i .r2, i .r3, i .r4)'
  IntOp $R3 $3 - $1
  IntOp $R4 $4 - $2
  IntOp $frameW $R1 - $R3
  IntOp $frameH $R2 - $R4

  !insertmacro SCALE $cw 640
  !insertmacro SCALE $ch 440
  IntOp $R5 $cw + $frameW
  IntOp $R6 $ch + $frameH
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i 0, i 0, i $R5, i $R6, i 0x16)i'

  GetDlgItem $1 $HWNDPARENT 1
  System::Call 'user32::ShowWindow(p $1, i 0)i'
  GetDlgItem $2 $HWNDPARENT 2
  System::Call 'user32::ShowWindow(p $2, i 0)i'
  GetDlgItem $0 $HWNDPARENT 1028
  System::Call 'user32::ShowWindow(p $0, i 0)i'
  GetDlgItem $0 $HWNDPARENT 3
  System::Call 'user32::ShowWindow(p $0, i 0)i'
  ; 隐藏 MUI 在页脚上方的 1px 分隔线（id=-1），自绘整页时它会横穿页面中部
  GetDlgItem $0 $HWNDPARENT -1
  ${If} $0 != 0
    System::Call 'user32::ShowWindow(p $0, i 0)i'
  ${EndIf}
!macroend

!macro LAYOUT_WINDOW_BODY
  System::Call 'user32::ShowWindow(p $HWNDPARENT, i 0)i'
  !insertmacro MEASURE_WINDOW_BODY
!macroend

!macro SHOW_PAGE_READY
  System::Call 'user32::ShowWindow(p $HWNDPARENT, i 5)i'
  System::Call 'user32::RedrawWindow(p $HWNDPARENT, p 0, p 0, i 0x181)i'
!macroend

Function LayoutWindow
  !insertmacro LAYOUT_WINDOW_BODY
FunctionEnd

Function PositionPageFull
  System::Call 'user32::SetWindowPos(p $dlgPage, p 0, i 0, i 0, i $cw, i $ch, i 0x14)i'
FunctionEnd

; ---------- 安装页 ----------
Function nsInstallPagePre
  System::Call 'user32::ShowWindow(p $HWNDPARENT, i 0)i'
  ${If} $autoInstall == "1"
    Abort
  ${EndIf}
  InitPluginsDir
  Call LoadFonts
  File /oname=$PLUGINSDIR\installer-install.bmp "${BUILD_RESOURCES_DIR}\installer-install.bmp"
  File /oname=$PLUGINSDIR\btn-change.bmp "${BUILD_RESOURCES_DIR}\btn-change.bmp"
  File /oname=$PLUGINSDIR\btn-primary-install.bmp "${BUILD_RESOURCES_DIR}\btn-primary-install.bmp"
  File /oname=$PLUGINSDIR\btn-secondary-cancel.bmp "${BUILD_RESOURCES_DIR}\btn-secondary-cancel.bmp"
  File /oname=$PLUGINSDIR\GitGUIPicker.exe "${BUILD_RESOURCES_DIR}\picker\GitGUIPicker.exe"

  nsDialogs::Create 1018
  Pop $dlgPage
  Call LayoutWindow
  Call PositionPageFull
  System::Call 'user32::SetWindowTextW(p $HWNDPARENT, w "GitGUI 安装")i'

  !insertmacro ADD_BMP_RAW $hBg installer-install.bmp 0 0 640 440

  ; 路径文字（Apple 安装器式居中一行，完整显示最终安装目录）
  !insertmacro SCALE $R6 60
  !insertmacro SCALE $R7 244
  !insertmacro SCALE $R8 520
  !insertmacro SCALE $R9 26
  System::Call 'user32::CreateWindowExW(i 0, w "Static", w "", i 0x50008281, i $R6, i $R7, i $R8, i $R9, p $dlgPage, p 0, p 0, p 0)p.r1'
  StrCpy $hPath $1
  CreateFont $R0 "HarmonyOS Sans SC" "10" "500"
  SendMessage $hPath ${WM_SETFONT} $R0 1
  SetCtlColors $hPath "1D1D1F" "FFFFFF"

  !insertmacro ADD_BMP $hBtnChange btn-change.bmp 268 274 104 24
  ${NSD_OnClick} $hBtnChange OnBrowseClick
  !insertmacro ADD_BMP $hBtnCancel btn-secondary-cancel.bmp 226 384 88 32
  ${NSD_OnClick} $hBtnCancel OnCancelClick
  !insertmacro ADD_BMP $hBtnInstall btn-primary-install.bmp 326 384 88 32
  ${NSD_OnClick} $hBtnInstall OnInstallClick

  System::Call 'user32::SetWindowPos(p $hBg, p 1, i 0, i 0, i 0, i 0, i 0x13)i'

  StrCpy $chosenDir "$INSTDIR"
  Call UpdateInstallPathText
  !insertmacro SHOW_PAGE_READY
  nsDialogs::Show
FunctionEnd

Function UpdateInstallPathText
  SendMessage $hPath ${WM_SETTEXT} 0 "STR:安装到  $chosenDir"
FunctionEnd

Function OnBrowseClick
  InitPluginsDir
  File /oname=$PLUGINSDIR\HarmonyOS-Sans-SC-Bold.ttf "${BUILD_RESOURCES_DIR}\fonts\HarmonyOS-Sans-SC-Bold.ttf"
  Delete "$TEMP\GitGUI-picker-result.txt"
  ExecWait '"$PLUGINSDIR\GitGUIPicker.exe" --owner "$HWNDPARENT" --dir "$chosenDir" --font "$PLUGINSDIR\HarmonyOS-Sans-SC-Regular.ttf" --font "$PLUGINSDIR\HarmonyOS-Sans-SC-Medium.ttf" --font "$PLUGINSDIR\HarmonyOS-Sans-SC-Bold.ttf" --out "$TEMP\GitGUI-picker-result.txt"' $0
  IfFileExists "$TEMP\GitGUI-picker-result.txt" pickerResult
  Goto pickerDone
pickerResult:
  ClearErrors
  FileOpen $1 "$TEMP\GitGUI-picker-result.txt" r
  ${IfNot} ${Errors}
    FileReadUTF16LE $1 $2
    FileClose $1
    ${If} $2 != ""
      StrCpy $chosenDir "$2"
      Call UpdateInstallPathText
    ${EndIf}
  ${EndIf}
  Delete "$TEMP\GitGUI-picker-result.txt"
pickerDone:
FunctionEnd

Function OnCancelClick
  GetDlgItem $0 $HWNDPARENT 2
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x111, p 2, p $0)i'
FunctionEnd

Function OnInstallClick
  GetDlgItem $0 $HWNDPARENT 1
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x111, p 1, p $0)i'
FunctionEnd

Function nsInstallPageLeave
  StrCpy $INSTDIR "$chosenDir"
  ${If} $INSTDIR == ""
    MessageBox MB_OK|MB_ICONEXCLAMATION "请选择安装位置。"
    Abort
  ${EndIf}

  ; 安装前先关闭正在运行的 GitGUI，避免旧程序占用 exe 导致覆盖失败
  Call CloseRunningApp
  ${If} $R2 == "1"
    Abort
  ${ElseIf} $R2 == "2"
    MessageBox MB_OK|MB_ICONEXCLAMATION "无法关闭正在运行的 GitGUI，请手动退出后重试。"
    Abort
  ${EndIf}

  ${IfNot} ${UAC_IsAdmin}
    WriteINIStr "$TEMP\GitGUI-setup-state.ini" state mode "all"
    WriteINIStr "$TEMP\GitGUI-setup-state.ini" state dir "$INSTDIR"
    ShowWindow $HWNDPARENT ${SW_HIDE}
    !insertmacro UAC_RunElevated
    ${Switch} $0
      ${Case} 0
        ${If} $1 = 1
          Quit
        ${EndIf}
        ${If} $1 = 3
        ${OrIf} $2 = 0x666666
          MessageBox mb_IconStop|mb_TopMost|mb_SetForeground "需要管理员权限才能安装 GitGUI。"
        ${EndIf}
        ${Break}
      ${Case} 1223
        ${Break}
      ${Default}
        MessageBox mb_IconStop|mb_TopMost|mb_SetForeground "无法获取管理员权限（错误 $0）。"
        ${Break}
    ${EndSwitch}
    ShowWindow $HWNDPARENT ${SW_SHOW}
    BringToFront
    Abort
  ${EndIf}
  StrCpy $installMode all
  SetShellVarContext all
  ; 切页前先隐藏窗口，进度页绘制完成后再显示，避免闪出原生 instfiles 灰页
  ShowWindow $HWNDPARENT ${SW_HIDE}
FunctionEnd

; ---------- 安装进度页（与其他页面一致的 nsDialogs 纯自定义页） ----------
Function nsProgressPagePre
  ; 提权后的内层实例和静默安装也必须在写入前再次确认旧进程已退出
  Call CloseRunningApp
  ${If} $R2 != "0"
    ${If} $R2 == "2"
      MessageBox MB_OK|MB_ICONEXCLAMATION "无法关闭正在运行的 GitGUI，请手动退出后重试。"
    ${EndIf}
    SetErrorLevel 2
    Quit
  ${EndIf}
  System::Call 'user32::ShowWindow(p $HWNDPARENT, i 0)i'
  InitPluginsDir
  Call LoadFonts
  File /oname=$PLUGINSDIR\installer-progress.bmp "${BUILD_RESOURCES_DIR}\installer-progress.bmp"
  File /oname=$PLUGINSDIR\installer-finish.bmp "${BUILD_RESOURCES_DIR}\installer-finish.bmp"
  File /oname=$PLUGINSDIR\check-on.bmp "${BUILD_RESOURCES_DIR}\check-on.bmp"
  File /oname=$PLUGINSDIR\check-off.bmp "${BUILD_RESOURCES_DIR}\check-off.bmp"
  File /oname=$PLUGINSDIR\btn-primary-done.bmp "${BUILD_RESOURCES_DIR}\btn-primary-done.bmp"

  nsDialogs::Create 1018
  Pop $dlgPage
  !insertmacro MEASURE_WINDOW_BODY
  Call PositionPageFull
  System::Call 'user32::SetWindowTextW(p $HWNDPARENT, w "GitGUI 安装")i'

  !insertmacro ADD_BMP_RAW $hBg installer-progress.bmp 0 0 640 440

  !insertmacro SCALE $progX 180
  !insertmacro SCALE $progY 244
  !insertmacro SCALE $progW 280
  !insertmacro SCALE $progH 6
  System::Call 'user32::CreateWindowExW(i 0, w "Static", w "", i 0x50000000, i $progX, i $progY, i 0, i $progH, p $dlgPage, p 0, p 0, p 0)p.r1'
  StrCpy $hProgFill $1
  SetCtlColors $hProgFill "FFFFFF" "0a7aff"

  !insertmacro SCALE $R6 60
  !insertmacro SCALE $R7 256
  !insertmacro SCALE $R8 520
  !insertmacro SCALE $R9 22
  System::Call 'user32::CreateWindowExW(i 0, w "Static", w "0%", i 0x50008281, i $R6, i $R7, i $R8, i $R9, p $dlgPage, p 0, p 0, p 0)p.r1'
  StrCpy $hProgPct $1
  CreateFont $R0 "HarmonyOS Sans SC" "9" "500"
  SendMessage $hProgPct ${WM_SETFONT} $R0 1
  SetCtlColors $hProgPct "6e6e73" "FFFFFF"
  StrCpy $progPct "0"

  ; 完成态控件提前创建并隐藏，安装完成后原地切换，避免切页闪烁
  StrCpy $launchChecked "1"
  !insertmacro ADD_BMP $hBtnCheck check-on.bmp 230 220 180 24
  ${NSD_OnClick} $hBtnCheck OnToggleLaunch
  !insertmacro ADD_BMP $hBtnDone btn-primary-done.bmp 276 384 88 32
  ${NSD_OnClick} $hBtnDone OnFinishClick
  System::Call 'user32::ShowWindow(p $hBtnCheck, i 0)i'
  System::Call 'user32::ShowWindow(p $hBtnDone, i 0)i'
  System::Call 'user32::SetWindowPos(p $hBg, p 1, i 0, i 0, i 0, i 0, i 0x13)i'

  !insertmacro SHOW_PAGE_READY

  ; 页面进入消息循环后由定时器启动后台安装线程，安装期间 UI 线程持续泵消息，进度实时刷新且不卡不闪
  GetFunctionAddress $0 OnProgressShow
  nsDialogs::CreateTimer $0 1
  nsDialogs::Show
FunctionEnd

Function OnProgressShow
  GetFunctionAddress $0 OnProgressShow
  nsDialogs::KillTimer $0
  StrCpy $installFailed "0"
  GetFunctionAddress $0 ProgressWorker
  BgWorker::CallAndWait
  ${If} $installFailed == "1"
    MessageBox MB_OK|MB_ICONSTOP "$installError"
    SetErrorLevel 2
    Quit
  ${EndIf}
  Call ShowInstallFinished
FunctionEnd

Function ProgressWorker
  Call DoInstall
FunctionEnd

Function ShowInstallFinished
  System::Call 'user32::ShowWindow(p $hProgFill, i 0)i'
  System::Call 'user32::ShowWindow(p $hProgPct, i 0)i'
  !insertmacro SCALE $R6 640
  !insertmacro SCALE $R7 440
  System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\installer-finish.bmp", i 0, i $R6, i $R7, i 0x10)p.r1'
  System::Call 'user32::SendMessageW(p $hBg, i 0x172, p 0, p r1)i'
  System::Call 'user32::ShowWindow(p $hBtnCheck, i 5)i'
  System::Call 'user32::ShowWindow(p $hBtnDone, i 5)i'
  System::Call 'user32::SetWindowTextW(p $HWNDPARENT, w "GitGUI 安装: 安装完成")i'
FunctionEnd

; Nsis7z::ExtractWithCallback 回调：先弹出已完成字节数、再弹出总字节数
Function InstallProgressCb
  Pop $R0
  Pop $R1
  StrCpy $R2 0
  ${If} $R1 > 0
    ; 先缩到 KB 再乘 100，避免 已完成*100 在 32 位整数下溢出成负数
    IntOp $R2 $R0 / 1024
    IntOp $R3 $R1 / 1024
    ${If} $R3 > 0
      IntOp $R2 $R2 * 100
      IntOp $R2 $R2 / $R3
    ${Else}
      StrCpy $R2 0
    ${EndIf}
  ${EndIf}
  ${If} $R2 > 100
    StrCpy $R2 100
  ${EndIf}
  ${If} $R2 == $progPct
    Return
  ${EndIf}
  StrCpy $progPct $R2
  IntOp $R3 $progW * $R2
  IntOp $R3 $R3 / 100
  System::Call 'user32::SetWindowPos(p $hProgFill, p 0, i $progX, i $progY, i $R3, i $progH, i 0x14)i'
  System::Call 'gdi32::CreateRoundRectRgn(i 0, i 0, i $R3, i $progH, i $progH, i $progH)p.r4'
  System::Call 'user32::SetWindowRgn(p $hProgFill, p r4, i 1)i'
  SendMessage $hProgPct ${WM_SETTEXT} 0 "STR:$R2%"
FunctionEnd

; 关闭正在运行的 GitGUI：$R2 = 0 成功或未运行，1 用户取消，2 无法关闭
Function CloseRunningApp
  StrCpy $R2 "0"
  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
  ${If} $R0 != 0
    Return
  ${EndIf}
  ${IfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
  ${AndIf} $autoInstall != "1"
  ${AndIf} $appCloseConfirmed != "1"
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "GitGUI 正在运行，安装前需要先关闭。$\r$\n是否立即关闭 GitGUI 并继续安装？" /SD IDCANCEL IDOK appCloseConfirmedLabel
    StrCpy $R2 "1"
    Return
  ${EndIf}
  appCloseConfirmedLabel:
  StrCpy $appCloseConfirmed "1"
  StrCpy $appCloseRetries 0
  appCloseLoop:
    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    ${If} $R0 != 0
      Return
    ${EndIf}
    ${nsProcess::CloseProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    Sleep 400
    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    ${If} $R0 == 0
      ${nsProcess::KillProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      Sleep 400
    ${EndIf}
    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    ${If} $R0 != 0
      Return
    ${EndIf}
    IntOp $appCloseRetries $appCloseRetries + 1
    ${If} $appCloseRetries >= 10
      StrCpy $R2 "2"
      Return
    ${EndIf}
    Sleep 300
    Goto appCloseLoop
FunctionEnd

; 安装体只保留一份；执行页结束后 NSIS 自动进入完成页，无需再起辅助进程模拟点击
Function DoInstall
  StrCpy $installFailed "0"
  StrCpy $installError ""
  InitPluginsDir
  StrCpy $appExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  Call CloseRunningApp
  ${If} $R2 != "0"
    StrCpy $installFailed "1"
    StrCpy $installError "无法关闭正在运行的 GitGUI，请手动退出 GitGUI 后重新安装。"
    Return
  ${EndIf}
  !insertmacro setLinkVars

  StrCpy $keepShortcuts "false"
  !insertmacro setIsTryToKeepShortcuts
  ${if} $isTryToKeepShortcuts == "true"
    ReadRegStr $R1 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" KeepShortcuts
    ${if} $R1 == "true"
    ${andIf} ${FileExists} "$appExe"
      StrCpy $keepShortcuts "true"
    ${endIf}
  ${endif}

  !insertmacro uninstallOldVersion SHELL_CONTEXT
  !insertmacro handleUninstallResult SHELL_CONTEXT
  ${if} $installMode == "all"
    !insertmacro uninstallOldVersion HKEY_CURRENT_USER
    !insertmacro handleUninstallResult HKEY_CURRENT_USER
  ${endIf}

  ; 旧版本卸载后必须确认旧 exe 已被删除，避免被占用时解压静默跳过却写入新版本号
  ${If} ${FileExists} "$appExe"
    ClearErrors
    Delete "$appExe"
    ${If} ${FileExists} "$appExe"
      StrCpy $installFailed "1"
      StrCpy $installError "旧版本 GitGUI 文件被占用，无法替换。请退出 GitGUI 后重试。"
      Return
    ${EndIf}
  ${EndIf}

  SetOutPath $INSTDIR
  !ifdef UNINSTALLER_ICON
    File /oname=uninstallerIcon.ico "${UNINSTALLER_ICON}"
  !endif

  ; 应用包直接解压到安装目录：不落中转目录、不二次复制，只写一遍磁盘
  !ifdef COMPRESS
    SetCompress off
  !endif
  !ifdef APP_64
    File /oname=$PLUGINSDIR\app-64.${COMPRESSION_METHOD} "${APP_64}"
  !endif
  !ifdef COMPRESS
    SetCompress "${COMPRESS}"
  !endif
  !ifdef APP_64
    ${If} ${Silent}
      Nsis7z::Extract "$PLUGINSDIR\app-64.${COMPRESSION_METHOD}"
    ${Else}
      GetFunctionAddress $R9 InstallProgressCb
      Nsis7z::ExtractWithCallback "$PLUGINSDIR\app-64.${COMPRESSION_METHOD}" $R9
      ; 收尾到 100%，避免整除取整停在 99%
      StrCpy $progPct ""
      Push 1048576
      Push 1048576
      Call InstallProgressCb
    ${EndIf}
    Delete "$PLUGINSDIR\app-64.${COMPRESSION_METHOD}"
  !endif

  ${IfNot} ${FileExists} "$appExe"
    StrCpy $installFailed "1"
    StrCpy $installError "GitGUI 程序文件解压失败，请检查磁盘空间或安全软件拦截后重试。"
    Return
  ${EndIf}

  WriteUninstaller "$INSTDIR\${UNINSTALL_FILENAME}"

  ; 清理旧版本 installer 误写入 32 位注册表视图的安装信息
  SetRegView 32
  DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}"
  DeleteRegKey SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}"
  SetRegView 64
  !insertmacro registryAddInstallInfo
  !insertmacro addStartMenuLink $keepShortcuts
  !insertmacro addDesktopLink $keepShortcuts

  ${if} ${FileExists} "$newStartMenuLink"
    StrCpy $launchLink "$newStartMenuLink"
  ${else}
    StrCpy $launchLink "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${EndIf}

  ${if} ${isForceRun}
  ${andIf} ${Silent}
    HideWindow
    !insertmacro StartApp
  ${endIf}
FunctionEnd

; ---------- 完成态（与进度页同一页面，无切页闪烁） ----------
Function OnToggleLaunch
  ${If} $launchChecked == "1"
    StrCpy $launchChecked "0"
    ${NSD_SetStretchedImage} $hBtnCheck "$PLUGINSDIR\check-off.bmp" $hImgTmp
  ${Else}
    StrCpy $launchChecked "1"
    ${NSD_SetStretchedImage} $hBtnCheck "$PLUGINSDIR\check-on.bmp" $hImgTmp
  ${EndIf}
FunctionEnd

Function OnFinishClick
  ${If} $launchChecked == "1"
    ${StdUtils.ExecShellAsUser} $1 "$launchLink" "open" ""
  ${EndIf}
  SetErrorLevel 0
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x10, p 0, p 0)i'
FunctionEnd

Page custom nsInstallPagePre nsInstallPageLeave
Page custom nsProgressPagePre

; ---------- 静默安装（无分页流程） ----------
Section "install" INSTALL_SECTION_ID
SectionEnd

; ---------- 卸载 ----------
Function un.checkAppRunning
  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
  ${If} $R0 != 0
    Return
  ${EndIf}
  ${IfNot} ${Silent}
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "GitGUI 正在运行，卸载前需要先关闭。$\r$\n是否立即关闭 GitGUI 并继续卸载？" /SD IDCANCEL IDOK unKillApp
    Quit
  ${EndIf}
  unKillApp:
  StrCpy $R1 0
  unKillLoop:
    ${nsProcess::CloseProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    Sleep 300
    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    ${If} $R0 == 0
      ${nsProcess::KillProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      Sleep 300
    ${EndIf}
    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    ${If} $R0 != 0
      Return
    ${EndIf}
    IntOp $R1 $R1 + 1
    ${If} $R1 >= 10
      MessageBox MB_OK|MB_ICONEXCLAMATION "无法关闭正在运行的 GitGUI，请手动退出后重试。" /SD IDOK
      Quit
    ${EndIf}
    Goto unKillLoop
FunctionEnd

Function un.onInit
  SetOutPath $INSTDIR
  ${LogSet} on
  !insertmacro check64BitAndSetRegView

  ${GetParameters} $R0
  ${GetOptions} $R0 "/S" $R1
  ${IfNot} ${Errors}
    SetSilent silent
  ${EndIf}

  ; 记录 NSIS 启动卸载器时传入的目录；注册表安装信息缺失时不能被默认路径覆盖，否则会删错目录、留下整个安装盘残留
  StrCpy $R9 $INSTDIR
  !insertmacro initMultiUserCustom
  ${If} $INSTDIR != $R9
  ${AndIfNot} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
  ${AndIf} ${FileExists} "$R9\${UNINSTALL_FILENAME}"
    StrCpy $INSTDIR $R9
  ${EndIf}

  ${If} ${Silent}
    ${If} $installMode == "all"
    ${AndIfNot} ${UAC_IsAdmin}
      !insertmacro UAC_RunElevated
      ${Switch} $0
        ${Case} 0
          ${If} $1 = 1
            Quit
          ${EndIf}
          ${Break}
        ${Default}
          Quit
          ${Break}
      ${EndSwitch}
    ${EndIf}
    Call un.checkAppRunning
  ${EndIf}
FunctionEnd

!macro UN_CLEANUP_BODY
  !insertmacro setLinkVars
  SetOutPath $TEMP
  RMDir /r $INSTDIR

  ; 更新覆盖安装时旧卸载器带 /KEEP_APP_DATA 或 --updated，保留用户数据；普通卸载一并清理
  ${GetParameters} $R0
  ${GetOptions} $R0 "/KEEP_APP_DATA" $R1
  ${If} ${Errors}
    ${GetOptions} $R0 "--updated" $R1
  ${EndIf}
  ${If} ${Errors}
    SetShellVarContext current
    RMDir /r "$APPDATA\${APP_FILENAME}"
    RMDir /r "$LOCALAPPDATA\${APP_FILENAME}"
    ; electron-updater 默认下载缓存：%LOCALAPPDATA%\<应用名小写>-updater
    RMDir /r "$LOCALAPPDATA\gitgui-updater"
    SetShellVarContext all
  ${EndIf}

  ${ifNot} ${isKeepShortcuts}
    WinShell::UninstAppUserModelId "${APP_ID}"
    !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
      WinShell::UninstShortcut "$oldDesktopLink"
      Delete "$oldDesktopLink"
    !endif
    !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
      WinShell::UninstShortcut "$oldStartMenuLink"
      Delete "$oldStartMenuLink"
    !endif
  ${endIf}
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'

  ; 64 位与 32 位（WOW6432Node）注册表视图下的安装/卸载信息都清掉
  SetRegView 64
  DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}"
  DeleteRegKey SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}"
  DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
  DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}"
  SetRegView 32
  DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}"
  DeleteRegKey SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}"
  DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
  DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}"
  ; HKCU\Software 不走 WOW64 重定向；旧版若把 32 位视图写进显式 WOW6432Node 路径也一并清掉
  DeleteRegKey HKCU "Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
  DeleteRegKey HKCU "Software\WOW6432Node\${APP_GUID}"
  SetRegView 64
!macroend

Function un.nsUnPagePre
  ${If} ${Silent}
    Abort
  ${EndIf}
  ${If} $installMode == "all"
  ${AndIfNot} ${UAC_IsAdmin}
    ShowWindow $HWNDPARENT ${SW_HIDE}
    !insertmacro UAC_RunElevated
    ${Switch} $0
      ${Case} 0
        ${If} $1 = 1
          Quit
        ${EndIf}
        ${If} $1 = 3
        ${OrIf} $2 = 0x666666
          MessageBox mb_IconStop|mb_TopMost|mb_SetForeground "需要管理员权限才能卸载 GitGUI。"
        ${EndIf}
        ${Break}
      ${Case} 1223
        ${Break}
      ${Default}
        MessageBox mb_IconStop|mb_TopMost|mb_SetForeground "无法获取管理员权限（错误 $0）。"
        ${Break}
    ${EndSwitch}
    ShowWindow $HWNDPARENT ${SW_SHOW}
    BringToFront
    Abort
  ${EndIf}

  InitPluginsDir
  File /oname=$PLUGINSDIR\installer-uninstall.bmp "${BUILD_RESOURCES_DIR}\installer-uninstall.bmp"
  File /oname=$PLUGINSDIR\btn-secondary-cancel.bmp "${BUILD_RESOURCES_DIR}\btn-secondary-cancel.bmp"
  File /oname=$PLUGINSDIR\btn-danger-uninstall.bmp "${BUILD_RESOURCES_DIR}\btn-danger-uninstall.bmp"
  nsDialogs::Create 1018
  Pop $dlgPage
  Call un.LayoutWindow
  System::Call 'user32::SetWindowPos(p $dlgPage, p 0, i 0, i 0, i $cw, i $ch, i 0x14)i'
  System::Call 'user32::SetWindowTextW(p $HWNDPARENT, w "卸载 GitGUI")i'

  !insertmacro ADD_BMP_RAW $hBg installer-uninstall.bmp 0 0 640 440
  !insertmacro ADD_BMP $hBtnCancel btn-secondary-cancel.bmp 226 384 88 32
  ${NSD_OnClick} $hBtnCancel un.OnUnCancelClick
  !insertmacro ADD_BMP $hBtnInstall btn-danger-uninstall.bmp 326 384 88 32
  ${NSD_OnClick} $hBtnInstall un.OnUnInstallClick
  System::Call 'user32::SetWindowPos(p $hBg, p 1, i 0, i 0, i 0, i 0, i 0x13)i'
  !insertmacro SHOW_PAGE_READY
  nsDialogs::Show
FunctionEnd

Function un.OnUnCancelClick
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x10, p 0, p 0)i'
FunctionEnd

Function un.OnUnInstallClick
  GetDlgItem $0 $HWNDPARENT 1
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x111, p 1, p $0)i'
FunctionEnd

Function un.nsUnPageLeave
  Call un.checkAppRunning
  !insertmacro UN_CLEANUP_BODY
FunctionEnd

; 静默卸载走 Section；交互卸载在 nsUnPageLeave 里执行，避免重复清理
Section "un.Uninstall"
  SectionIn RO
  ${If} ${Silent}
    !insertmacro UN_CLEANUP_BODY
  ${EndIf}
SectionEnd

Function un.nsUnDonePre
  InitPluginsDir
  File /oname=$PLUGINSDIR\installer-uninstalled.bmp "${BUILD_RESOURCES_DIR}\installer-uninstalled.bmp"
  File /oname=$PLUGINSDIR\btn-primary-done.bmp "${BUILD_RESOURCES_DIR}\btn-primary-done.bmp"
  nsDialogs::Create 1018
  Pop $dlgPage
  Call un.LayoutWindow
  System::Call 'user32::SetWindowPos(p $dlgPage, p 0, i 0, i 0, i $cw, i $ch, i 0x14)i'
  System::Call 'user32::SetWindowTextW(p $HWNDPARENT, w "卸载 GitGUI")i'

  !insertmacro ADD_BMP_RAW $hBg installer-uninstalled.bmp 0 0 640 440
  !insertmacro ADD_BMP $hBtnDone btn-primary-done.bmp 276 384 88 32
  ${NSD_OnClick} $hBtnDone un.OnUnDoneClick
  System::Call 'user32::SetWindowPos(p $hBg, p 1, i 0, i 0, i 0, i 0, i 0x13)i'
  !insertmacro SHOW_PAGE_READY
  nsDialogs::Show
FunctionEnd

Function un.OnUnDoneClick
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x10, p 0, p 0)i'
FunctionEnd

Function un.LayoutWindow
  !insertmacro LAYOUT_WINDOW_BODY
FunctionEnd

UninstPage custom un.nsUnPagePre un.nsUnPageLeave
UninstPage custom un.nsUnDonePre
UninstPage instfiles
