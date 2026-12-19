Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"
!define APP "agenttree-desktop.exe"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentTree"
!define RUN "Software\Microsoft\Windows\CurrentVersion\Run"
!define MUI_ICON "..\icons\icon.ico"
!define MUI_UNICON "..\icons\icon.ico"
!define MUI_ABORTWARNING
Name "AgentTree ${VERSION}"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\AgentTree"
SetCompressor /SOLID lzma
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "AgentTree"
VIAddVersionKey "FileDescription" "AgentTree 安装程序"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright (c) 2026 996007-hou"
!define MUI_WELCOMEPAGE_TITLE "安装 AgentTree ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "仅为当前用户安装。请先完全退出正在运行的 AgentTree，包括托盘中的程序。$\r$\n$\r$\n需要 Windows x64 和 WebView2 运行时。安装程序不会修改 AI 工具配置。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP}"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "将卸载 AgentTree 并移除开始菜单快捷方式。工作目录、原文件、本地索引和设置都会保留。请先完全退出 AgentTree。"
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "需要 64 位 Windows。"
    Abort
  ${EndIf}
FunctionEnd

Section "AgentTree"
  SetShellVarContext current
  !ifdef SANDBOX_TEST
    ReadEnvStr $0 "AGENTTREE_HOME"
    StrCmp $0 "" skipBackup
  !endif
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File /oname=backup-helper.exe "..\target\release\${APP}"
    ClearErrors
    ExecWait '"$PLUGINSDIR\backup-helper.exe" --backup-before-upgrade' $0
    IfErrors backupFailed
    StrCmp $0 0 backupReady
    backupFailed:
      Abort "本地数据备份失败，请检查索引读写权限和可用空间后重试。"
    backupReady:
  !ifdef SANDBOX_TEST
    skipBackup:
  !endif
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File "..\target\release\${APP}"
  File /oname=AgentTree-LICENSE.txt "..\..\LICENSE"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfErrors fail
  !ifndef SANDBOX_TEST
    CreateShortcut "$SMPROGRAMS\AgentTree.lnk" "$INSTDIR\${APP}"
    WriteRegStr HKCU "${KEY}" "DisplayName" "AgentTree"
    WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\${APP}"
    WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegDWORD HKCU "${KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
    IfErrors fail
  !endif
  Goto done
  fail:
    Abort "安装未完成，请检查安装目录的写入权限。"
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  ClearErrors
  Delete "$INSTDIR\${APP}"
  IfErrors 0 removed
    Abort "请完全退出 AgentTree 后重试。"
  removed:
  Delete "$INSTDIR\AgentTree-LICENSE.txt"
  !ifndef SANDBOX_TEST
    ReadRegStr $0 HKCU "${RUN}" "AgentTree"
    ${If} $0 == '"$INSTDIR\${APP}" --tray'
      DeleteRegValue HKCU "${RUN}" "AgentTree"
    ${EndIf}
    ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
    ${If} $0 == "$INSTDIR"
      Delete "$SMPROGRAMS\AgentTree.lnk"
      DeleteRegKey HKCU "${KEY}"
    ${EndIf}
  !endif
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
