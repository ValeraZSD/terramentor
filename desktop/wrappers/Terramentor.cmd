@echo off
rem Starts Terramentor with a console window, so the log is visible. The normal
rem way in is Terramentor.exe (no console); this one exists for when something
rem goes wrong and you want to see why. Both open the same app.
rem A course file named after it opens in the app; a relative one is read
rem against the folder you started from, which the launcher learns here.
set "TERRAMENTOR_CWD=%CD%"
cd /d "%~dp0"
rem An update that was cut short is undone first: the app may be without its
rem runtime. 3: an update is at work, and it opens the window. One line, read
rem whole before it runs: undoing may put another version of this file here.
if exist ".update\swap.json" if exist ".update\runner\desktop\recover.js" (".update\runner\runtime\node.exe" ".update\runner\desktop\recover.js" & if errorlevel 3 if not errorlevel 4 exit /b 0) & "%~dp0runtime\node.exe" "%~dp0desktop\launcher.js" %* & exit /b
"%~dp0runtime\node.exe" "%~dp0desktop\launcher.js" %*
