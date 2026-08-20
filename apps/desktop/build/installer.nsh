; ============================================================
; 波斯猫 AI（Bosimao）NSIS 自定义脚本 — E1 I2 · 结构版
; ------------------------------------------------------------
; 挂载方式：electron-builder include 钩子（build/installer.nsh，
; 注入于生成脚本顶部，宏对模板全部可见）
; 写死方案：electron-builder 官方 NSIS + include 宏钩子
;   （默认 5 屏：欢迎/许可/目录/进度/完成 +
;    第 6 屏「安装选项」= 本文件 customPageAfterChangeDir 新增）
; 语言：MUI_LANGUAGE 由 electron-builder installerLanguages 下发
;   （zh_CN → SimpChinese），本文件不重复插入避免宏冲突
; 文案/视觉为占位；PLACEHOLDER - T10.2 标注处由美工卡定稿
; ============================================================

!include LogicLib.nsh
!include nsDialogs.nsh

; ---------- 欢迎页品牌文案（占位，T10.2 可调） ----------
; 版本号 ${VERSION} 由 electron-builder 注入，随 package.json 联动（AC-S10）
!define MUI_WELCOMEPAGE_TITLE "欢迎安装 波斯猫 AI"
!define MUI_WELCOMEPAGE_SUBTITLE "波斯猫 AI 将为你安装 AI 员工工作台——安装完成后即可连接你的平台并开始经营工作。$\r$\n版本 ${VERSION}"

; ---------- 完成页品牌文案（占位，T10.2 可调） ----------
!define MUI_FINISHPAGE_TITLE "安装完成"
!define MUI_FINISHPAGE_TEXT "波斯猫 AI 已安装到你的电脑。现在开始设置你的 AI 员工团队。"

; ---------- 任意页取消弹确认（S2 全局规格） ----------
!define MUI_ABORTWARNING

; ============================================================
; 第 6 屏「安装选项」（目录页后、进度页前插入）
; 三项：桌面快捷方式（默认勾）/ 开始菜单（默认勾）/ 开机自启（默认不勾）
; ============================================================
Var OptionsDesktop
Var OptionsStartMenu
Var OptionsAutoStart
Var OptionsDialog
Var optDesktop
Var optStartMenu
Var optAutoStart

Function InstallOptionsPage
  ${If} ${Silent}
    ; 静默安装（/S，自动更新用）跳过安装选项页，用默认值：桌面+开始菜单勾、自启不勾
    StrCpy $optDesktop "true"
    StrCpy $optStartMenu "true"
    StrCpy $optAutoStart "false"
    Abort
  ${EndIf}
  nsDialogs::Create 1018
  Pop $OptionsDialog
  ${If} $OptionsDialog == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 8u 100% 18u "安装选项"
  Pop $0
  ${NSD_CreateLabel} 0 28u 100% 26u "选择要创建的快捷方式与启动行为。"
  Pop $0

  ${NSD_CreateCheckbox} 0 60u 100% 14u "创建桌面快捷方式"
  Pop $OptionsDesktop
  ${NSD_SetState} $OptionsDesktop ${BST_CHECKED}

  ${NSD_CreateCheckbox} 0 78u 100% 14u "添加到开始菜单"
  Pop $OptionsStartMenu
  ${NSD_SetState} $OptionsStartMenu ${BST_CHECKED}

  ${NSD_CreateCheckbox} 0 96u 100% 14u "开机时自动启动 波斯猫 AI（可加快每日开工）"
  Pop $OptionsAutoStart
  ${NSD_SetState} $OptionsAutoStart ${BST_UNCHECKED}

  nsDialogs::Show
FunctionEnd

Function InstallOptionsPageLeave
  ${NSD_GetState} $OptionsDesktop $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $optDesktop "true"
  ${Else}
    StrCpy $optDesktop "false"
  ${EndIf}
  ${NSD_GetState} $OptionsStartMenu $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $optStartMenu "true"
  ${Else}
    StrCpy $optStartMenu "false"
  ${EndIf}
  ${NSD_GetState} $OptionsAutoStart $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $optAutoStart "true"
  ${Else}
    StrCpy $optAutoStart "false"
  ${EndIf}
FunctionEnd

!macro customPageAfterChangeDir
  Page custom InstallOptionsPage InstallOptionsPageLeave
!macroend

; ============================================================
; 安装完成钩子：按安装选项落地（官方 customInstall 钩子）
; electron-builder 已创建默认快捷方式；未勾选则删除；
; 勾选开机自启则写 HKCU Run 注册表
; ============================================================
!macro customInstall
  ${If} $optDesktop == "false"
    ${If} ${FileExists} "$newDesktopLink"
      Delete "$newDesktopLink"
    ${EndIf}
  ${EndIf}

  ${If} $optStartMenu == "false"
    ${If} ${FileExists} "$newStartMenuLink"
      Delete "$newStartMenuLink"
      ; 完成页「运行」回退到应用本体
      StrCpy $launchLink "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${EndIf}
  ${EndIf}

  ${If} $optAutoStart == "true"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "波斯猫 AI" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  ${EndIf}
!macroend

; ============================================================
; 卸载钩子：清理开机自启注册表项（数据目录不动，卸载保留数据）
; ============================================================
!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "波斯猫 AI"
!macroend
