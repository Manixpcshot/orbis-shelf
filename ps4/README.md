# PS4 package

The native app reads a LAN address from `orbis-shelf.url` on USB and opens it in the PS4 Internet Browser. The companion and file queue run on the computer.

## Build on Windows

Use OpenOrbis PS4 Toolchain v0.5.4, a Zig toolchain with Clang and LLD, Node.js, PowerShell, and a .NET runtime supported by the SDK's PkgTool. Point the build script at the extracted OpenOrbis and Zig executables.

```powershell
powershell -ExecutionPolicy Bypass -File ps4/build.ps1 -Toolchain "C:\tools\OpenOrbis\PS4Toolchain" -Zig "C:\tools\zig\zig.exe"
```

The package is written to `ps4/dist/Orbis-Shelf-PS4.pkg`, or the directory specified by `-OutputDirectory`. The app uses title ID `ORBS00001`.
