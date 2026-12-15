; Uninstall: remove the dbdraft command (resources\cli) from the current user's PATH.
; Skipped when the uninstaller runs as part of an update, so the command keeps working.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR\resources\cli'; $$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $$true); if ($$k -and ($$k.GetValueNames() -contains 'Path')) { $$v = [string]$$k.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); $$kind = $$k.GetValueKind('Path'); $$n = (($$v -split ';') | Where-Object { $$_.Trim() -and ([Environment]::ExpandEnvironmentVariables($$_.Trim().Trim([char]34)).TrimEnd([char]92, [char]47) -ne $$d) }) -join ';'; if ($$n -ne $$v) { if ($$n) { $$k.SetValue('Path', $$n, $$kind) } else { $$k.DeleteValue('Path') }; [Environment]::SetEnvironmentVariable('DBDRAFT_PATH_REFRESH', '1', 'User'); [Environment]::SetEnvironmentVariable('DBDRAFT_PATH_REFRESH', $$null, 'User') } }"`
    Pop $0
  ${endIf}
!macroend
