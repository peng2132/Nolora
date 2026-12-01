!define MUI_LANGDLL_WINDOWTITLE "$(noloraLanguageTitle)"
!define MUI_LANGDLL_INFO "$(noloraLanguagePrompt)"

; Keep an existing installation's language. On a fresh install, use the
; primary Windows UI language, with English as the unsupported-language fallback.
!macro NoloraSelectSetupLanguage uiLanguage installedLanguage
  ${If} "${installedLanguage}" == "${LANG_ENGLISH}"
  ${OrIf} "${installedLanguage}" == "${LANG_SIMPCHINESE}"
    StrCpy $LANGUAGE "${installedLanguage}"
  ${Else}
    IntOp $LANGUAGE "${uiLanguage}" & 0x03ff
    ${If} $LANGUAGE = 0x04
      StrCpy $LANGUAGE ${LANG_SIMPCHINESE}
    ${Else}
      StrCpy $LANGUAGE ${LANG_ENGLISH}
    ${EndIf}
  ${EndIf}
!macroend

; Tauri 2.12 calls this macro during .onInit. Modern UI normally uses any saved
; language unconditionally, even after an uninstall that keeps application data.
!macroundef MUI_LANGDLL_DISPLAY
!macro MUI_LANGDLL_DISPLAY
  Push $0
  Push $1
  ReadRegStr $1 HKCU "${UNINSTKEY}" "UninstallString"
  ${If} $1 == ""
    ReadRegStr $1 HKLM "${UNINSTKEY}" "UninstallString"
  ${EndIf}
  ${If} $1 != ""
    ReadRegStr $1 HKCU "${MUI_LANGDLL_REGISTRY_KEY}" "${MUI_LANGDLL_REGISTRY_VALUENAME}"
  ${EndIf}
  System::Call 'kernel32::GetUserDefaultUILanguage() i.r0'
  !insertmacro NoloraSelectSetupLanguage $0 $1

  ; Neither managed upgrades nor unattended setup should wait on a language dialog.
  ${IfNot} ${Silent}
    ${GetOptions} $CMDLINE "/P" $0
    ${If} ${Errors}
      ${GetOptions} $CMDLINE "/UPDATE" $0
      ${If} ${Errors}
        LangDLL::LangDialog "${MUI_LANGDLL_WINDOWTITLE}" "${MUI_LANGDLL_INFO}" A ${MUI_LANGDLL_LANGUAGES} ""
        Pop $LANGUAGE
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
  ${If} $LANGUAGE == "cancel"
    Abort
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Passive and silent installs also need a language for updates and uninstall.
  WriteRegStr HKCU "${MUI_LANGDLL_REGISTRY_KEY}" "${MUI_LANGDLL_REGISTRY_VALUENAME}" $LANGUAGE
!macroend

!define MUI_WELCOMEPAGE_TITLE "$(noloraWelcomeTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(noloraWelcomeText)"
!define MUI_DIRECTORYPAGE_TEXT_TOP "$(noloraDirectoryText)"
!define MUI_FINISHPAGE_TITLE "$(noloraFinishTitle)"
!define MUI_FINISHPAGE_TEXT "$(noloraFinishText)"
!define MUI_FINISHPAGE_RUN_TEXT "$(noloraLaunch)"
