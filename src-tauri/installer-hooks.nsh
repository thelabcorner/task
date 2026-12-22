; installer-hooks.nsh
; Small NSIS lifecycle hooks for Task (elevated, perMachine).
;
; Ownership contract:
;   * The elevated uninstaller directly removes ONLY its exact current-install
;     64-bit Debugger value, never running an installed executable as admin.
;     A custom install directory may be writable by an unprivileged user.
;   * Ambiguous/foreign entries are preserved and cannot be adopted.
;   * PREINSTALL stays read-only and checks path identity BEFORE any file copy,
;     preventing a moved-install upgrade from stranding the old IFEO pointer.
;   * POSTINSTALL never re-enables opt-in, but checks current-path ownership
;     and binary presence before claiming the install is complete.
;
; Windows paths are case-insensitive, but the bridge's CLI flag is NOT.
; StrCmp compares path/command spelling without case; StrCmpS must first
; verify that the final 19 characters are the literal lowercase
; " --task-ifeo-bridge". An uppercase flag is foreign to the Rust parser.

!define TASK_IFEO_KEY "SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe"
!ifndef TASK_IFEO_ROOT_HANDLE
  !define TASK_IFEO_ROOT_HANDLE 0x80000002
!endif

; Return status in $R7: 0=absent, 1=REG_SZ present in $R9, 2=foreign type,
; 3=read/permission error. RegOpenKeyExW and RegQueryValueExW distinguish
; ERROR_FILE_NOT_FOUND (safe absence) from every other failure. Never infer
; absence from ReadRegStr alone, because it also returns an empty string on
; access errors. ROOT_HANDLE is parameterized for the isolated HKCU tests.
!macro TaskIfeoReadLiveDebugger SCOPE
  StrCpy $R9 ""
  StrCpy $R7 3
  SetRegView 64
  System::Call 'advapi32::RegOpenKeyExW(p ${TASK_IFEO_ROOT_HANDLE}, w "${TASK_IFEO_KEY}", i 0, i 0x0101, *p .r0) i .r1'
  StrCmp $1 2 ${SCOPE}_Absent
  StrCmp $1 0 ${SCOPE}_Opened
  Goto ${SCOPE}_Error

  ${SCOPE}_Opened:
    System::Call 'advapi32::RegQueryValueExW(p r0, w "Debugger", p 0, *i .r2, p 0, *i .r3) i .r1'
    System::Call 'advapi32::RegCloseKey(p r0) i .r4'
    StrCmp $4 0 0 ${SCOPE}_Error
    StrCmp $1 2 ${SCOPE}_Absent
    StrCmp $1 0 0 ${SCOPE}_Error
    StrCmp $2 1 ${SCOPE}_ReadString ${SCOPE}_Foreign

  ${SCOPE}_ReadString:
    ClearErrors
    ReadRegStr $R9 HKLM "${TASK_IFEO_KEY}" "Debugger"
    IfErrors ${SCOPE}_Error
    StrCpy $R7 1
    Goto ${SCOPE}_Done

  ${SCOPE}_Absent:
    StrCpy $R7 0
    Goto ${SCOPE}_Done

  ${SCOPE}_Foreign:
    StrCpy $R7 2
    Goto ${SCOPE}_Done

  ${SCOPE}_Error:
    StrCpy $R9 ""
    StrCpy $R7 3

  ${SCOPE}_Done:
    SetRegView lastused
!macroend

; Reads the live Debugger and jumps to OWNED_LABEL when it is the canonical
; Task value, a case variant, or a verbatim/extended-prefix spelling of the
; same executable. NOT_OWNED_LABEL preserves absent/foreign values; ERROR_LABEL
; must abort before any file cleanup when ownership cannot be read.
!macro TaskIfeoCheckLiveOwned OWNED_LABEL NOT_OWNED_LABEL ERROR_LABEL SCOPE
  !insertmacro TaskIfeoReadLiveDebugger ${SCOPE}_Read
  StrCmp $R7 3 ${ERROR_LABEL}
  StrCmp $R7 1 0 ${NOT_OWNED_LABEL}

  ; Match exact CLI flag first. Case-insensitive path matching follows.
  StrCpy $R8 $R9 19 -19
  StrCmpS $R8 " --task-ifeo-bridge" 0 ${NOT_OWNED_LABEL}
  StrCmp $R9 '"$INSTDIR\TaskManagerBridge.exe" --task-ifeo-bridge' ${OWNED_LABEL} 0

  ; Conservative same-executable tail. This catches verbatim prefixes such as
  ; \\?\ and other path spellings without trying to canonicalize Windows paths.
  ; SCOPE keeps the internal labels unique across multiple insertions.
    StrCpy $R6 'TaskManagerBridge.exe" --task-ifeo-bridge'
    StrLen $R5 $R6
    StrLen $R3 $R9
    IntCmp $R3 $R5 ${SCOPE}_Tail ${NOT_OWNED_LABEL} ${SCOPE}_Tail
  ${SCOPE}_Tail:
    IntOp $R3 $R3 - $R5
    StrCpy $R4 $R9 "" $R3
    StrCmp $R4 $R6 ${OWNED_LABEL} ${NOT_OWNED_LABEL}
!macroend

; Fail-closed 64-bit registry cleanup by the installer itself. The helper may
; be missing or replaced in a writable directory, so MUST NOT be invoked as
; administrator by the uninstaller. Never remove the entire IFEO key.
!macro TaskIfeoRemoveOwned LABEL
  ; Never execute an installed helper elevated; custom install paths may be
  ; writable by a non-administrator. The installer itself does exact cleanup.
  !insertmacro TaskIfeoReadLiveDebugger ${LABEL}_InitialRead
  StrCmp $R7 3 ${LABEL}_Ambiguous
  StrCmp $R7 0 ${LABEL}_Done
  StrCmp $R7 2 ${LABEL}_Done
  StrCpy $R8 $R9 19 -19
  StrCmpS $R8 " --task-ifeo-bridge" 0 ${LABEL}_Other
  StrCmp $R9 '"$INSTDIR\TaskManagerBridge.exe" --task-ifeo-bridge' ${LABEL}_Exact ${LABEL}_Other

  ${LABEL}_Other:
    !insertmacro TaskIfeoCheckLiveOwned ${LABEL}_Ambiguous ${LABEL}_Done ${LABEL}_Ambiguous ${LABEL}_OtherCheck
    Goto ${LABEL}_Done

  ${LABEL}_Exact:
    ; Repeat the ownership check immediately before deletion; never knowingly
    ; overwrite an admin's intervening foreign Debugger registration.
    !insertmacro TaskIfeoReadLiveDebugger ${LABEL}_PreDeleteRead
    StrCmp $R7 3 ${LABEL}_ReadFailed
    StrCmp $R7 1 0 ${LABEL}_Changed
    StrCpy $R8 $R9 19 -19
    StrCmpS $R8 " --task-ifeo-bridge" 0 ${LABEL}_Changed
    StrCmp $R9 '"$INSTDIR\TaskManagerBridge.exe" --task-ifeo-bridge' ${LABEL}_Delete ${LABEL}_Changed

  ${LABEL}_Changed:
    !insertmacro TaskIfeoCheckLiveOwned ${LABEL}_Ambiguous ${LABEL}_Done ${LABEL}_Ambiguous ${LABEL}_ChangedCheck
    Goto ${LABEL}_Done

  ${LABEL}_Delete:
    ClearErrors
    DeleteRegValue HKLM "${TASK_IFEO_KEY}" "Debugger"
    IfErrors ${LABEL}_DeleteFailed
    !insertmacro TaskIfeoReadLiveDebugger ${LABEL}_VerifyDelete
    StrCmp $R7 0 ${LABEL}_Removed ${LABEL}_DeleteFailed

  ${LABEL}_Removed:
    SetRegView lastused
    Goto ${LABEL}_Done

  ${LABEL}_ReadFailed:
  ${LABEL}_DeleteFailed:
    SetRegView lastused
    Goto ${LABEL}_Ambiguous

  ${LABEL}_Ambiguous:
    IfSilent ${LABEL}_Abort
    MessageBox MB_ICONSTOP|MB_OK "Task could not safely remove its Task Manager replacement Debugger, or its registration points to an ambiguous installation. Setup is stopping rather than deleting a foreign value or executing a replaceable installed helper. Repair the registered Task installation or use ownership-aware recovery."
    ${LABEL}_Abort:
    Abort

  ${LABEL}_Done:
!macroend

; The upstream Restart Manager helper is best-effort: registration or list
; failures can fall through. Probe existing payloads before the first copy
; without truncating, creating, or writing to them. This also catches a
; companion that has restarted since the process check.
!macro TaskRequireReplaceable FILE SCOPE
  System::Call 'kernel32::CreateFileW(w "${FILE}", i 0x40000000, i 0, p 0, i 3, i 0x80, p 0) p .r0 ?e'
  Pop $1
  StrCmp $0 -1 ${SCOPE}_Unavailable
  System::Call 'kernel32::CloseHandle(p r0) i .r2'
  StrCmp $2 0 ${SCOPE}_Blocked ${SCOPE}_Done
  ${SCOPE}_Unavailable:
    ; ERROR_FILE_NOT_FOUND / ERROR_PATH_NOT_FOUND: fresh installation.
    StrCmp $1 2 ${SCOPE}_Done
    StrCmp $1 3 ${SCOPE}_Done
  ${SCOPE}_Blocked:
    SetErrorLevel 1
    IfSilent ${SCOPE}_Abort
    MessageBox MB_ICONSTOP|MB_OK "Task cannot replace ${FILE}. Close Task and its MCP clients, or resolve the file access error before retrying."
  ${SCOPE}_Abort:
    Abort
  ${SCOPE}_Done:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Close Task before mutating IFEO. Tauri runs the same check after this hook;
  ; doing it first means a user cancel at that prompt cannot leave the opt-in
  ; removed without an uninstall. The guard keeps other hosts buildable.
  !ifmacrodef CheckIfAppIsRunning
    !insertmacro CheckIfAppIsRunning "$INSTDIR\Task.exe" "Task"
    !insertmacro CheckIfAppIsRunning "$INSTDIR\task-mcp.exe" "Task MCP"
    !insertmacro CheckIfAppIsRunning "$INSTDIR\TaskManagerBridge.exe" "Task Manager Bridge"
  !endif
  !insertmacro TaskIfeoRemoveOwned TaskIfeoPreUninstall
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; This runs BEFORE Tauri's app-running prompt and file copy. Refuse a moved
  ; Task IFEO registration without mutating anything (including on cancel).
  !insertmacro TaskIfeoReadLiveDebugger TaskIfeoPreInstallRead
  StrCmp $R7 3 TaskIfeoPreInstallReadFailed
  StrCmp $R7 1 0 TaskIfeoPreInstallForeign
  StrCpy $R8 $R9 19 -19
  StrCmpS $R8 " --task-ifeo-bridge" 0 TaskIfeoPreInstallForeign
  StrCmp $R9 '"$INSTDIR\TaskManagerBridge.exe" --task-ifeo-bridge' TaskIfeoPreInstallDone 0
  TaskIfeoPreInstallForeign:
  !insertmacro TaskIfeoCheckLiveOwned TaskIfeoPreInstallMoved TaskIfeoPreInstallDone TaskIfeoPreInstallReadFailed TaskIfeoPreInstallCheck
  Goto TaskIfeoPreInstallDone

  TaskIfeoPreInstallMoved:
    IfSilent TaskIfeoPreInstallAbort
    MessageBox MB_ICONSTOP|MB_OK "A Task Manager replacement registration points to a different or ambiguous installation. Disable or repair that registration before installing Task into this directory. No files or IFEO settings have been changed."
    TaskIfeoPreInstallAbort:
    Abort

  TaskIfeoPreInstallReadFailed:
    IfSilent TaskIfeoPreInstallReadAbort
    MessageBox MB_ICONSTOP|MB_OK "Task cannot verify the 64-bit Task Manager replacement registration. Setup is stopping before copying files or changing IFEO. Resolve registry access and retry."
    TaskIfeoPreInstallReadAbort:
    Abort

  TaskIfeoPreInstallDone:
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Never re-enable. Validate current install identity rather than accepting
  ; a bridge that remains registered to a different directory.
  !insertmacro TaskIfeoReadLiveDebugger TaskIfeoPostInstallRead
  StrCmp $R7 3 TaskIfeoPostInstallReadFailed
  StrCmp $R7 1 0 TaskIfeoPostInstallForeign
  StrCpy $R8 $R9 19 -19
  StrCmpS $R8 " --task-ifeo-bridge" 0 TaskIfeoPostInstallForeign
  StrCmp $R9 '"$INSTDIR\TaskManagerBridge.exe" --task-ifeo-bridge' TaskIfeoPostInstallOwned 0
  TaskIfeoPostInstallForeign:
  !insertmacro TaskIfeoCheckLiveOwned TaskIfeoPostInstallMoved TaskIfeoPostInstallDone TaskIfeoPostInstallReadFailed TaskIfeoPostInstallCheck
  Goto TaskIfeoPostInstallDone

  TaskIfeoPostInstallOwned:
    IfFileExists "$INSTDIR\Task.exe" 0 TaskIfeoPostInstallMissing
    IfFileExists "$INSTDIR\TaskManagerBridge.exe" 0 TaskIfeoPostInstallMissing
    Goto TaskIfeoPostInstallDone

  TaskIfeoPostInstallMissing:
    IfSilent TaskIfeoPostInstallMissingAbort
    MessageBox MB_ICONSTOP|MB_OK "Task's Task Manager replacement is registered, but Task.exe or TaskManagerBridge.exe is missing after installation. Setup is stopping instead of leaving a broken Task Manager entry."
    TaskIfeoPostInstallMissingAbort:
    Abort

  TaskIfeoPostInstallMoved:
    IfSilent TaskIfeoPostInstallMovedAbort
    MessageBox MB_ICONSTOP|MB_OK "Task's Task Manager replacement points to a different or ambiguous directory, so this installation cannot be confirmed safe. Disable the old registration or repair the originally registered install."
    TaskIfeoPostInstallMovedAbort:
    Abort

  TaskIfeoPostInstallReadFailed:
    IfSilent TaskIfeoPostInstallReadAbort
    MessageBox MB_ICONSTOP|MB_OK "Task cannot verify the 64-bit Task Manager replacement registration after installation. Setup is stopping rather than claiming success with an unknown registry state."
    TaskIfeoPostInstallReadAbort:
    Abort

  TaskIfeoPostInstallDone:
!macroend
