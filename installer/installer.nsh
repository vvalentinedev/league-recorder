; Hooks for electron-builder's NSIS installer (electron-builder.yml: nsis.include).

; Uninstalling (not updating, which also runs the uninstaller): remove what the
; app set up outside its own folder. Recordings stay where they are.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; Installed for all users, $LOCALAPPDATA would be ProgramData: the app's data is the user's.
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endIf}

    ; Launch at login (Electron writes this value; see applyLoginItem in src/gui/main.ts).
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "League Recorder"

    ; The app's own OBS may still be running: end it, and only it, so its folder can go.
    nsExec::Exec `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command "Get-Process obs64 -ErrorAction SilentlyContinue | Where-Object { $$_.Path -like '$LOCALAPPDATA\league-recorder\*' } | Stop-Process -Force"`
    Pop $0
    Sleep 500
    ; OBS (about 400 MB unpacked) and logs.
    RMDir /r "$LOCALAPPDATA\league-recorder"

    ; Game capture: a scheduled task and an OBS copy in Program Files, which
    ; only an admin can remove. Ask Windows for that only if it was turned on.
    nsExec::Exec `schtasks.exe /query /tn "League Recorder OBS"`
    Pop $0
    ${if} $0 == 0
      ExecShellWait "runas" "powershell.exe" `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "Stop-ScheduledTask -TaskName 'League Recorder OBS' -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName 'League Recorder OBS' -Confirm:$$false -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1; Remove-Item -Recurse -Force -ErrorAction SilentlyContinue '$PROGRAMFILES64\League Recorder OBS', '$PROGRAMFILES64\League Recorder\obs', '$PROGRAMFILES64\League Recorder\VERSION'"` SW_HIDE
    ${endIf}

    ${if} $installMode == "all"
      SetShellVarContext all
    ${endIf}
  ${endIf}
!macroend
