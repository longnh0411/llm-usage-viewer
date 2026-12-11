; Inno Setup script cho LLM Usage Viewer (Windows).
; Build: .\scripts\build-windows-installer.ps1
;   -> dist\llm-usage-view_<version>_x64_setup.exe
;
; Các define có thể override từ command line (/D...):
;   MyAppVersion, SourceExe, SourceIcon, OutputDir

#ifndef MyAppVersion
  #define MyAppVersion "0.1.0"
#endif
#ifndef SourceExe
  #define SourceExe "..\..\.output\release\zuv-server.exe"
#endif
#ifndef SourceIcon
  #define SourceIcon "..\..\.output\zuv.ico"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\dist"
#endif

[Setup]
AppId={{A3F1C2D4-5B6E-4F70-8A91-2C3D4E5F6A7B}
AppName=LLM Usage Viewer
AppVersion={#MyAppVersion}
AppVerName=LLM Usage Viewer {#MyAppVersion}
AppPublisher=LongNH94
VersionInfoVersion=0.1.0.0
DefaultDirName={localappdata}\Programs\llm-usage-view
DefaultGroupName=LLM Usage Viewer
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir={#OutputDir}
OutputBaseFilename=llm-usage-view_{#MyAppVersion}_x64_setup
SetupIconFile={#SourceIcon}
UninstallDisplayIcon={app}\zuv.ico
UninstallDisplayName=LLM Usage Viewer
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
RestartApplications=no
AllowNoIcons=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SourceExe}"; DestDir: "{app}"; DestName: "zuv-server.exe"; Flags: ignoreversion
Source: "{#SourceIcon}"; DestDir: "{app}"; DestName: "zuv.ico"; Flags: ignoreversion

[Icons]
Name: "{group}\LLM Usage Viewer"; Filename: "{app}\zuv-server.exe"; WorkingDir: "{app}"; IconFilename: "{app}\zuv.ico"
Name: "{group}\Uninstall LLM Usage Viewer"; Filename: "{uninstallexe}"
Name: "{autodesktop}\LLM Usage Viewer"; Filename: "{app}\zuv-server.exe"; WorkingDir: "{app}"; IconFilename: "{app}\zuv.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\zuv-server.exe"; Description: "{cm:LaunchProgram,LLM Usage Viewer}"; Flags: nowait postinstall skipifsilent
