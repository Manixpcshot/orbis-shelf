param(
    [Parameter(Mandatory)][string]$Toolchain,
    [Parameter(Mandatory)][string]$Zig,
    [string]$OutputDirectory = (Join-Path $PSScriptRoot 'dist')
)

$ErrorActionPreference = 'Stop'
$Toolchain = (Resolve-Path -LiteralPath $Toolchain).Path
$Zig = (Resolve-Path -LiteralPath $Zig).Path
$OutputDirectory = (New-Item -ItemType Directory -Force -Path $OutputDirectory).FullName

function Invoke-BuildTool([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program exited with code $LASTEXITCODE" }
}

$id = 'ORBS00001'
$contentId = "IV0000-${id}_00-ORBISSHELF000000"
$version = '01.00'
$bin = Join-Path $Toolchain 'bin/windows'
$pkgTool = Join-Path $bin 'PkgTool.Core.exe'
$stage = Join-Path $OutputDirectory 'package'
$system = Join-Path $stage 'sce_sys'
$about = Join-Path $system 'about'
New-Item -ItemType Directory -Force -Path $about | Out-Null

$zigEnvironment = & $Zig env | Out-String | ConvertFrom-Json
$zigInclude = Join-Path $zigEnvironment.lib_dir 'include'
$source = Join-Path $PSScriptRoot 'launcher.c'
$object = Join-Path $OutputDirectory 'launcher.o'
$elf = Join-Path $OutputDirectory 'launcher.elf'
$oelf = Join-Path $OutputDirectory 'launcher.oelf'

Invoke-BuildTool $Zig @(
    'cc', '-target', 'x86_64-freebsd', '-x', 'c', '-std=c11', '-O2',
    '-fPIC', '-funwind-tables', '-fno-stack-protector', '-nostdinc',
    '-isystem', (Join-Path $Toolchain 'include'), '-isystem', $zigInclude,
    '-c', $source, '-o', $object
)
Invoke-BuildTool $Zig @(
    'ld.lld', '-m', 'elf_x86_64', '-pie', '--script', (Join-Path $Toolchain 'link.x'),
    '--eh-frame-hdr', "-L$Toolchain/lib", (Join-Path $Toolchain 'lib/crt1.o'), $object,
    '-lc', '-lkernel', '-lSceSysUtil', '-lSceUserService', '-lSceSystemService', '-o', $elf
)

$previousRollForward = $env:DOTNET_ROLL_FORWARD
$previousToolchain = $env:OO_PS4_TOOLCHAIN
$env:DOTNET_ROLL_FORWARD = 'Major'
$env:OO_PS4_TOOLCHAIN = $Toolchain
Push-Location -LiteralPath $stage
try {
    Copy-Item -LiteralPath (Join-Path $Toolchain 'samples/hello_world/sce_sys/about/right.sprx') -Destination $about -Force
    Invoke-BuildTool 'node' @((Join-Path $PSScriptRoot 'icon.mjs'), (Join-Path $system 'icon0.png'))
    Invoke-BuildTool (Join-Path $bin 'create-fself.exe') @("-in=$elf", "-out=$oelf", '--eboot', 'eboot.bin', '--paid', '0x3800000000000011')
    $sfo = 'sce_sys/param.sfo'
    Invoke-BuildTool $pkgTool @('sfo_new', $sfo)
    $metadata = @(
        @('APP_TYPE', 'Integer', '4', '1'),
        @('APP_VER', 'Utf8', '8', $version),
        @('ATTRIBUTE', 'Integer', '4', '0'),
        @('CATEGORY', 'Utf8', '4', 'gd'),
        @('CONTENT_ID', 'Utf8', '48', $contentId),
        @('DOWNLOAD_DATA_SIZE', 'Integer', '4', '0'),
        @('SYSTEM_VER', 'Integer', '4', '0'),
        @('TITLE', 'Utf8', '128', 'Orbis Shelf'),
        @('TITLE_ID', 'Utf8', '12', $id),
        @('VERSION', 'Utf8', '8', $version)
    )
    foreach ($row in $metadata) {
        Invoke-BuildTool $pkgTool @('sfo_setentry', $sfo, $row[0], '--type', $row[1],
            '--maxsize', $row[2], '--value', $row[3])
    }

    Invoke-BuildTool (Join-Path $bin 'create-gp4.exe') @(
        '-out', 'package.gp4', "--content-id=$contentId",
        '--files', 'eboot.bin sce_sys/about/right.sprx sce_sys/param.sfo sce_sys/icon0.png'
    )
    Invoke-BuildTool $pkgTool @('pkg_build', 'package.gp4', $OutputDirectory)
    $generated = Join-Path $OutputDirectory "$contentId.pkg"
    $final = Join-Path $OutputDirectory 'Orbis-Shelf-PS4.pkg'
    Move-Item -LiteralPath $generated -Destination $final -Force
    Get-FileHash -Algorithm SHA256 -LiteralPath $final
} finally {
    Pop-Location
    $env:DOTNET_ROLL_FORWARD = $previousRollForward
    $env:OO_PS4_TOOLCHAIN = $previousToolchain
}
