!macro customInstall
  DetailPrint "Installing cake-worker CLI..."
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\worker\install-worker-cli.ps1" -SourceBundle "$INSTDIR\resources\worker\cake-worker.mjs"'
  Pop $0
!macroend
