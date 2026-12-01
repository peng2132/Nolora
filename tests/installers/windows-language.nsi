Unicode true
RequestExecutionLevel user
SilentInstall silent
Name "Nolora setup language check"
OutFile "${PROBE_EXE}"

!include MUI2.nsh
!include FileFunc.nsh
!include "${NOLORA_HOOK}"
!define MUI_DISABLE_INSERT_LANGUAGE_AFTER_PAGES_WARNING
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

!macro AssertSetupLanguage uiLanguage installedLanguage expected
  !insertmacro NoloraSelectSetupLanguage "${uiLanguage}" "${installedLanguage}"
  ${If} $LANGUAGE != "${expected}"
    SetErrorLevel 1
    Quit
  ${EndIf}
!macroend

Section
  !insertmacro AssertSetupLanguage 1033 "" 1033
  !insertmacro AssertSetupLanguage 2052 "" 2052
  !insertmacro AssertSetupLanguage 4100 "" 2052
  !insertmacro AssertSetupLanguage 1036 "" 1033
  !insertmacro AssertSetupLanguage 2052 "1033" 1033
  !insertmacro AssertSetupLanguage 1033 "2052" 2052
  !insertmacro AssertSetupLanguage 2052 "invalid" 2052
  SetErrorLevel 0
SectionEnd
