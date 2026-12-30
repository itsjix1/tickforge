<#
Signs the release APK. Run `gradlew assembleRelease` first.

Creates the signing key on the first run, outside of this repository. The password is typed
here without being shown. It is not written to a file, a log or a command line. Only the
programs that need it receive it, through their environment.

Losing the key or its password means that no update can ever be installed over the app.
#>
param(
    [string] $KeyFile = (Join-Path $HOME 'tickforge-signing\tickforge-release.p12')
)
$ErrorActionPreference = 'Stop'
$variable = 'TICKFORGE_KEY_PASSWORD'
$alias = 'tickforge'

function Find-Existing([string[]] $Candidates, [string] $What) {
    foreach ($candidate in $Candidates) {
        if ($candidate -and (Test-Path $candidate)) { return $candidate }
    }
    throw "$What was not found"
}

function Read-Password([string] $Prompt) {
    $secure = Read-Host $Prompt -AsSecureString
    return (New-Object Net.NetworkCredential '', $secure).Password
}

function Invoke-Tool([string] $Program, [string[]] $Arguments, [string] $Problem) {
    & $Program $Arguments
    if ($LASTEXITCODE -ne 0) { throw $Problem }
}

$java = Find-Existing @($env:JAVA_HOME, "$env:ProgramFiles\Android\Android Studio\jbr") 'A JDK'
$sdk = Find-Existing @($env:ANDROID_HOME, "$env:LOCALAPPDATA\Android\Sdk") 'The Android SDK'
$tools = Get-ChildItem "$sdk\build-tools" -Directory |
    Where-Object { Test-Path "$($_.FullName)\lib\apksigner.jar" } |
    Sort-Object { [version] ($_.Name -replace '-.*') } | Select-Object -Last 1
$signer = "$($tools.FullName)\lib\apksigner.jar"

$release = Join-Path $PSScriptRoot 'app\build\outputs\apk\release'
$unsigned = Find-Existing @("$release\app-release-unsigned.apk") 'The unsigned APK'
$version = (Get-Content "$release\output-metadata.json" -Raw | ConvertFrom-Json).elements[0].versionName
$signed = "$release\tickforge-$version.apk"

$repository = (Split-Path $PSScriptRoot -Parent) + '\'
$KeyFile = [IO.Path]::GetFullPath($KeyFile)
if ($KeyFile.StartsWith($repository, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The key must not be inside the repository'
}

$isNew = -not (Test-Path $KeyFile)
try {
    if (-not (Get-Item "env:$variable" -ErrorAction SilentlyContinue)) {
        if ($isNew) {
            Write-Host "A new signing key will be created: $KeyFile"
            $password = Read-Password 'Choose a password (at least 12 characters)'
            if ($password -cne (Read-Password 'Type it again')) { throw 'The passwords differ' }
            if ($password -cnotmatch '^[\x21-\x7e]{12,}$') {
                throw 'Use at least 12 letters, digits or signs of an English keyboard, without spaces'
            }
        } else {
            $password = Read-Password "Password of $KeyFile"
        }
        Set-Item "env:$variable" $password
        $password = $null
    }
    if ($isNew) {
        New-Item -ItemType Directory -Force (Split-Path $KeyFile) | Out-Null
        Invoke-Tool "$java\bin\keytool.exe" @(
            '-genkeypair', '-keystore', $KeyFile, '-storetype', 'PKCS12', '-alias', $alias,
            '-keyalg', 'RSA', '-keysize', '4096', '-validity', '10950', '-dname', 'CN=Tickforge',
            '-storepass:env', $variable
        ) 'The key could not be created'
    }
    Invoke-Tool "$java\bin\java.exe" @(
        '--enable-native-access=ALL-UNNAMED', '-jar', $signer, 'sign',
        '--ks', $KeyFile, '--ks-key-alias', $alias,
        '--ks-pass', "env:$variable", '--v4-signing-enabled', 'false', '--out', $signed, $unsigned
    ) 'The APK could not be signed. Is the password right?'
} finally {
    Remove-Item "env:$variable" -ErrorAction SilentlyContinue
}

Invoke-Tool "$java\bin\java.exe" @(
    '--enable-native-access=ALL-UNNAMED', '-jar', $signer, 'verify', '--print-certs', $signed
) 'The signature is not valid'
Write-Host "`nSigned: $signed"
if ($isNew) {
    Write-Host "`nBack up this file and its password in two different safe places, now:`n  $KeyFile"
}
