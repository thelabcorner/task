[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [switch]$RemoveOwned,
    [string]$ExpectedInstallDir,
    [string]$ClassifyDebuggerValue,
    [string]$ClassifyDebuggerValueBase64,
    [switch]$Inspect
)

$ErrorActionPreference = 'Stop'

try {
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {
}

$script:IfeoKey = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe'
$script:DebuggerName = 'Debugger'
$script:BridgeFileName = 'TaskManagerBridge.exe'
$script:BridgeFlag = ' --task-ifeo-bridge'
$script:MaxValueLength = 32768

function New-Report {
    [pscustomobject][ordered]@{
        kind = 'task-taskmgr-ifeo-repair'
        scriptVersion = 1
        timestampUtc = [DateTime]::UtcNow.ToString('o')
        ok = $true
        mode = 'inspect'
        elevated = $false
        registryView = 'Registry64'
        registryPath = 'HKLM\' + $script:IfeoKey
        valueName = $script:DebuggerName
        expectedInstallDir = $null
        expectedBridgePath = $null
        keyExists = $null
        valuePresent = $null
        valueNameActual = $null
        valueKind = $null
        originalValue = $null
        classification = 'unassessed'
        classificationReason = $null
        trimmedValue = $null
        pathText = $null
        normalizedValuePath = $null
        expectedNormalizedBridgePath = $null
        regValueLine = $null
        action = 'none'
        removed = $false
        backupPath = $null
        backupVerified = $null
        preDeleteValuePresent = $null
        preDeleteClassification = $null
        preDeleteRevalidation = $null
        postDeleteValuePresent = $null
        postDeleteClassification = $null
        retainedOwned = $null
        errors = @()
    }
}

function Add-Error {
    param(
        [psobject]$Report,
        [string]$Message
    )
    $Report.ok = $false
    $Report.errors = @($Report.errors) + $Message
}

function Test-IsElevated {
    try {
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = New-Object Security.Principal.WindowsPrincipal -ArgumentList $identity
        return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    } catch {
        return $false
    }
}

function Resolve-ExpectedInstallDir {
    param([string]$Value)

    if ([string]::IsNullOrWhiteSpace($Value)) {
        throw 'ExpectedInstallDir is required and must not be empty.'
    }
    if ([regex]::IsMatch($Value, '[\x00-\x1F\x7F]')) {
        throw 'ExpectedInstallDir contains control characters.'
    }
    if ($Value.Contains('"')) {
        throw 'ExpectedInstallDir must not contain a double quote.'
    }

    $path = $Value
    $withoutPrefix = $path
    if ($withoutPrefix.StartsWith('\\?\', [StringComparison]::Ordinal)) {
        $withoutPrefix = $withoutPrefix.Substring(4)
    }

    $driveAbsolute = [regex]::IsMatch($withoutPrefix, '^[A-Za-z]:\\')
    $unc = [regex]::IsMatch($withoutPrefix, '^\\\\[^\\/]+[\\/][^\\/]+')
    if (-not ($driveAbsolute -or $unc)) {
        throw 'ExpectedInstallDir must be an absolute drive path (for example C:\Task) or a UNC path.'
    }
    $colonCheck = $withoutPrefix
    if ($driveAbsolute) {
        $colonCheck = $withoutPrefix.Substring(2)
    }
    if ($colonCheck.Contains(':')) {
        throw 'ExpectedInstallDir must not contain alternate data stream or extra drive colons.'
    }
    if ([regex]::IsMatch($withoutPrefix, '[*?<>|]')) {
        throw 'ExpectedInstallDir must not contain wildcard or reserved characters.'
    }

    $segments = @($withoutPrefix -split '[\\/]+')
    foreach ($segment in $segments) {
        if ($segment -eq '.' -or $segment -eq '..') {
            throw 'ExpectedInstallDir must not contain . or .. path segments.'
        }
        if ($segment.Length -gt 0 -and ($segment.EndsWith('.') -or $segment.EndsWith(' '))) {
            throw 'ExpectedInstallDir segments must not end with a dot or space.'
        }
    }

    if ($driveAbsolute) {
        $relative = $withoutPrefix.Substring(3)
        if ([string]::IsNullOrWhiteSpace($relative)) {
            throw 'ExpectedInstallDir must include a folder below the drive root.'
        }
    } else {
        $parts = @($withoutPrefix.TrimStart('\') -split '[\\/]+')
        if ($parts.Count -lt 3) {
            throw 'ExpectedInstallDir must include a share and a folder below it.'
        }
    }

    return $path
}

function Get-ExpectedBridgePath {
    param([string]$InstallDir)
    $trimmed = $InstallDir -replace '[\\/]+$', ''
    return ($trimmed + '\' + $script:BridgeFileName)
}

function Get-NormalizedComparePath {
    param([string]$Path)
    if ($null -eq $Path) {
        return ''
    }
    $text = $Path.Replace('/', '\')
    if ($text.StartsWith('\\?\', [StringComparison]::Ordinal)) {
        $text = $text.Substring(4)
    }
    return $text.TrimEnd([char[]]@('\'))
}

function ConvertTo-RegEscapedString {
    param([string]$Value)
    if ($null -eq $Value) {
        return ''
    }
    $builder = New-Object System.Text.StringBuilder
    foreach ($character in $Value.ToCharArray()) {
        $code = [int]$character
        if ($code -lt 32 -or $code -eq 127) {
            throw 'Cannot encode control characters in a .reg backup value.'
        }
        if ($character -eq '\') {
            [void]$builder.Append('\\')
        } elseif ($character -eq '"') {
            [void]$builder.Append('\"')
        } else {
            [void]$builder.Append($character)
        }
    }
    return $builder.ToString()
}

function ConvertFrom-Base64Utf8 {
    param([string]$Text)
    try {
        $bytes = [Convert]::FromBase64String($Text)
    } catch {
        throw 'ClassifyDebuggerValueBase64 is not valid Base64.'
    }
    return [Text.Encoding]::UTF8.GetString($bytes)
}

function Get-DebuggerClassification {
    param(
        [string]$Value,
        [string]$ExpectedInstallDir
    )

    $result = [pscustomobject][ordered]@{
        classification = 'foreign'
        reason = ''
        originalValue = $Value
        trimmedValue = $null
        pathText = $null
        normalizedPath = $null
        expectedNormalizedPath = $null
        regValueLine = $null
    }

    if ($null -eq $Value) {
        $result.reason = 'value is null'
        return $result
    }
    if ($Value.Length -eq 0) {
        $result.reason = 'value is empty'
        return $result
    }
    if ($Value.Length -gt $script:MaxValueLength) {
        $result.reason = 'value is larger than the supported IFEO debugger limit'
        return $result
    }
    if ([regex]::IsMatch($Value, '[\x00-\x1F\x7F]')) {
        $result.reason = 'value contains control characters'
        return $result
    }
    if (-not [string]::Equals($Value, $Value.Trim(), [StringComparison]::Ordinal)) {
        $result.reason = 'value has leading or trailing whitespace'
        return $result
    }

    $result.trimmedValue = $Value.Trim()

    if (-not $Value.EndsWith($script:BridgeFlag, [StringComparison]::Ordinal)) {
        $result.reason = 'value does not end with the exact --task-ifeo-bridge suffix'
        return $result
    }

    $quoted = $Value.Substring(0, $Value.Length - $script:BridgeFlag.Length)
    if ($quoted.Length -lt 2 -or
        -not $quoted.StartsWith('"', [StringComparison]::Ordinal) -or
        -not $quoted.EndsWith('"', [StringComparison]::Ordinal)) {
        $result.reason = 'debugger path is not a single quoted argument'
        return $result
    }

    $pathText = $quoted.Substring(1, $quoted.Length - 2)
    $result.pathText = $pathText
    if ($pathText.Length -eq 0) {
        $result.reason = 'debugger path is empty'
        return $result
    }
    if ($pathText.IndexOf('"') -ge 0) {
        $result.reason = 'debugger path contains an embedded quote'
        return $result
    }
    if ($pathText.EndsWith('\', [StringComparison]::Ordinal) -or
        $pathText.EndsWith('/', [StringComparison]::Ordinal)) {
        $result.reason = 'debugger path ends with a directory separator'
        return $result
    }

    $leaf = ($pathText -split '[\\/]')[-1]
    if (-not [string]::Equals($leaf, $script:BridgeFileName, [StringComparison]::OrdinalIgnoreCase)) {
        $result.reason = 'debugger path does not name TaskManagerBridge.exe'
        return $result
    }

    $expectedBridgePath = Get-ExpectedBridgePath -InstallDir $ExpectedInstallDir
    $normalizedPath = Get-NormalizedComparePath -Path $pathText
    $expectedNormalizedPath = Get-NormalizedComparePath -Path $expectedBridgePath
    $result.normalizedPath = $normalizedPath
    $result.expectedNormalizedPath = $expectedNormalizedPath

    if (-not [string]::Equals($normalizedPath, $expectedNormalizedPath, [StringComparison]::OrdinalIgnoreCase)) {
        $result.reason = 'debugger path does not exactly match the expected install directory'
        return $result
    }

    $result.classification = 'owned'
    $result.reason = 'exact quoted TaskManagerBridge.exe with the bridge flag under the expected install directory'

    $escapedName = ConvertTo-RegEscapedString -Value $script:DebuggerName
    $escapedData = ConvertTo-RegEscapedString -Value $Value
    $result.regValueLine = '"' + $escapedName + '"="' + $escapedData + '"'
    return $result
}

function Read-IfeoValueFromKey {
    param([Microsoft.Win32.RegistryKey]$Key)

    try {
        $names = @($Key.GetValueNames())
        $actualName = $null
        foreach ($name in $names) {
            if ([string]::Equals($name, $script:DebuggerName, [StringComparison]::OrdinalIgnoreCase)) {
                $actualName = $name
                break
            }
        }
        if ($null -eq $actualName) {
            return [pscustomobject]@{
                KeyExists = $true
                ValuePresent = $false
                ValueName = $null
                Kind = $null
                Data = $null
                Error = $null
            }
        }

        $kind = $Key.GetValueKind($actualName)
        $data = $Key.GetValue($actualName, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        return [pscustomobject]@{
            KeyExists = $true
            ValuePresent = $true
            ValueName = $actualName
            Kind = $kind
            Data = $data
            Error = $null
        }
    } catch {
        return [pscustomobject]@{
            KeyExists = $true
            ValuePresent = $null
            ValueName = $null
            Kind = $null
            Data = $null
            Error = $_.Exception.Message
        }
    }
}

function Read-IfeoValue {
    param([Microsoft.Win32.RegistryKey]$BaseKey)

    $key = $null
    try {
        $key = $BaseKey.OpenSubKey($script:IfeoKey, $false)
        if ($null -eq $key) {
            return [pscustomobject]@{
                KeyExists = $false
                ValuePresent = $false
                ValueName = $null
                Kind = $null
                Data = $null
                Error = $null
            }
        }
        return Read-IfeoValueFromKey -Key $key
    } catch {
        return [pscustomobject]@{
            KeyExists = $null
            ValuePresent = $null
            ValueName = $null
            Kind = $null
            Data = $null
            Error = $_.Exception.Message
        }
    } finally {
        if ($null -ne $key) {
            $key.Dispose()
        }
    }
}

function Get-BackupDirectory {
    $programData = [Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)
    if ([string]::IsNullOrWhiteSpace($programData)) {
        throw 'The machine ProgramData folder is unavailable; refusing to delete without a backup location.'
    }
    $directory = [IO.Path]::Combine($programData, 'Task-IFEO-Recovery')
    [void][IO.Directory]::CreateDirectory($directory)
    $info = New-Object IO.DirectoryInfo -ArgumentList $directory
    if (($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw 'The dedicated IFEO backup folder is a reparse point; refusing to write a backup through it.'
    }
    return $directory
}

function Write-IfeoBackup {
    param(
        [string]$ValueName,
        [string]$ValueData,
        [string]$ExpectedInstallDir,
        [string]$ExpectedBridgePath
    )

    $directory = Get-BackupDirectory
    $escapedName = ConvertTo-RegEscapedString -Value $ValueName
    $escapedData = ConvertTo-RegEscapedString -Value $ValueData
    $stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
    $suffix = [Guid]::NewGuid().ToString('N').Substring(0, 12)
    $fileName = 'taskmgr-ifeo-' + $stamp + '-' + $suffix + '.reg'
    $path = [IO.Path]::Combine($directory, $fileName)

    $lines = @(
        'Windows Registry Editor Version 5.00',
        '',
        '; Task Manager IFEO recovery backup',
        '; Created (UTC): ' + [DateTime]::UtcNow.ToString('o'),
        '; Registry path: HKEY_LOCAL_MACHINE\' + $script:IfeoKey,
        '; Value name: ' + $escapedName,
        '; Expected install dir: ' + $ExpectedInstallDir,
        '; Expected bridge path: ' + $ExpectedBridgePath,
        '',
        '[HKEY_LOCAL_MACHINE\' + $script:IfeoKey + ']',
        '"' + $escapedName + '"="' + $escapedData + '"',
        ''
    )
    $content = $lines -join "`r`n"

    $stream = $null
    $writer = $null
    try {
        $stream = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        $writer = New-Object IO.StreamWriter -ArgumentList @($stream, [Text.Encoding]::Unicode)
        $writer.Write($content)
        $writer.Flush()
        $stream.Flush($true)
    } finally {
        if ($null -ne $writer) {
            $writer.Dispose()
        }
        if ($null -ne $stream) {
            $stream.Dispose()
        }
    }

    $readBack = [IO.File]::ReadAllText($path, [Text.Encoding]::Unicode)
    $needle = '"' + $escapedName + '"="' + $escapedData + '"'
    if (-not $readBack.Contains($needle)) {
        throw ('The .reg backup could not be verified at ' + $path + '; refusing to delete the registry value.')
    }

    return $path
}

function Invoke-OwnedRemoval {
    param(
        [psobject]$Snapshot,
        [string]$ValidatedDir,
        [string]$ExpectedBridgePath,
        [psobject]$Report
    )

    $baseKey = $null
    $key = $null
    try {
        $baseKey = [Microsoft.Win32.RegistryKey]::OpenBaseKey(
            [Microsoft.Win32.RegistryHive]::LocalMachine,
            [Microsoft.Win32.RegistryView]::Registry64
        )
        $key = $baseKey.OpenSubKey($script:IfeoKey, $true)
        if ($null -eq $key) {
            throw 'The IFEO key disappeared before deletion; nothing was removed.'
        }

        $live = Read-IfeoValueFromKey -Key $key
        if ($live.Error) {
            throw ('Cannot re-read the IFEO value before deletion: ' + $live.Error)
        }
        if (-not $live.ValuePresent) {
            throw 'The Debugger value disappeared before deletion; nothing was removed.'
        }
        if (-not [string]::Equals($live.ValueName, $Snapshot.ValueName, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'The Debugger value name changed before deletion; nothing was removed.'
        }
        if ($live.Kind -ne [Microsoft.Win32.RegistryValueKind]::String) {
            throw 'The Debugger value is no longer REG_SZ; nothing was removed.'
        }
        if (-not [string]::Equals([string]$live.Data, [string]$Snapshot.Data, [StringComparison]::Ordinal)) {
            throw 'The Debugger value changed before deletion; nothing was removed.'
        }

        $liveClass = Get-DebuggerClassification -Value ([string]$live.Data) -ExpectedInstallDir $ValidatedDir
        if ($liveClass.classification -ne 'owned') {
            throw 'The live Debugger value is no longer exactly Task-owned; nothing was removed.'
        }
        $Report.preDeleteValuePresent = $true
        $Report.preDeleteClassification = $liveClass.classification
        $Report.preDeleteRevalidation = 'unchanged-owned'

        $backupPath = Write-IfeoBackup -ValueName $live.ValueName -ValueData ([string]$live.Data) -ExpectedInstallDir $ValidatedDir -ExpectedBridgePath $ExpectedBridgePath
        $Report.backupPath = $backupPath
        $Report.backupVerified = $true

        $again = Read-IfeoValueFromKey -Key $key
        if ($again.Error) {
            throw ('Cannot re-read the IFEO value immediately before deletion: ' + $again.Error)
        }
        if (-not $again.ValuePresent) {
            throw 'The Debugger value disappeared immediately before deletion; nothing was removed.'
        }
        if (-not [string]::Equals($again.ValueName, $live.ValueName, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'The Debugger value name changed immediately before deletion; nothing was removed.'
        }
        if ($again.Kind -ne [Microsoft.Win32.RegistryValueKind]::String) {
            throw 'The Debugger value is no longer REG_SZ immediately before deletion; nothing was removed.'
        }
        if (-not [string]::Equals([string]$again.Data, [string]$live.Data, [StringComparison]::Ordinal)) {
            throw 'The Debugger value changed immediately before deletion; nothing was removed.'
        }

        $againClass = Get-DebuggerClassification -Value ([string]$again.Data) -ExpectedInstallDir $ValidatedDir
        if ($againClass.classification -ne 'owned') {
            throw 'The live Debugger value is no longer exactly Task-owned immediately before deletion; nothing was removed.'
        }

        $key.DeleteValue($again.ValueName, $true)
        $Report.removed = $true
        $Report.action = 'removed'
    } finally {
        if ($null -ne $key) {
            $key.Dispose()
        }
        if ($null -ne $baseKey) {
            $baseKey.Dispose()
        }
    }

    $verifyBase = $null
    try {
        $verifyBase = [Microsoft.Win32.RegistryKey]::OpenBaseKey(
            [Microsoft.Win32.RegistryHive]::LocalMachine,
            [Microsoft.Win32.RegistryView]::Registry64
        )
        $post = Read-IfeoValue -BaseKey $verifyBase
        if ($post.Error) {
            throw ('Cannot verify the IFEO value after deletion: ' + $post.Error)
        }

        $Report.postDeleteValuePresent = $post.ValuePresent
        if ($post.ValuePresent) {
            if ($post.Kind -eq [Microsoft.Win32.RegistryValueKind]::String) {
                $postClass = Get-DebuggerClassification -Value ([string]$post.Data) -ExpectedInstallDir $ValidatedDir
                $Report.postDeleteClassification = $postClass.classification
                if ($postClass.classification -eq 'owned') {
                    $Report.retainedOwned = $true
                    throw 'The Task-owned IFEO Debugger value is still present after deletion.'
                }
            } else {
                $Report.postDeleteClassification = 'foreign'
            }
        } else {
            $Report.postDeleteClassification = 'absent'
        }
        $Report.retainedOwned = $false
    } finally {
        if ($null -ne $verifyBase) {
            $verifyBase.Dispose()
        }
    }
}

$report = New-Report
$exitCode = 1

try {
    if ($env:OS -ne 'Windows_NT') {
        throw 'This recovery script supports Windows only.'
    }

    $isElevated = Test-IsElevated
    $report.elevated = $isElevated
    $isWhatIf = [bool]$WhatIfPreference

    $classifyByString = $PSBoundParameters.ContainsKey('ClassifyDebuggerValue')
    $classifyByBase64 = $PSBoundParameters.ContainsKey('ClassifyDebuggerValueBase64')
    $isClassifyMode = $classifyByString -or $classifyByBase64

    if ($isClassifyMode) {
        $report.mode = 'classify'
        if ($RemoveOwned -or $Inspect) {
            throw 'ClassifyDebuggerValue mode cannot be combined with RemoveOwned or Inspect.'
        }
        if ($classifyByString -and $classifyByBase64) {
            throw 'Supply only one of ClassifyDebuggerValue or ClassifyDebuggerValueBase64.'
        }
        if (-not $PSBoundParameters.ContainsKey('ExpectedInstallDir')) {
            throw 'ExpectedInstallDir is required for ClassifyDebuggerValue.'
        }

        $validatedDir = Resolve-ExpectedInstallDir -Value $ExpectedInstallDir
        $expectedBridgePath = Get-ExpectedBridgePath -InstallDir $validatedDir
        if ($classifyByBase64) {
            $value = ConvertFrom-Base64Utf8 -Text $ClassifyDebuggerValueBase64
        } else {
            $value = $ClassifyDebuggerValue
        }

        $classification = Get-DebuggerClassification -Value $value -ExpectedInstallDir $validatedDir
        $report.expectedInstallDir = $validatedDir
        $report.expectedBridgePath = $expectedBridgePath
        $report.originalValue = $value
        $report.classification = $classification.classification
        $report.classificationReason = $classification.reason
        $report.trimmedValue = $classification.trimmedValue
        $report.pathText = $classification.pathText
        $report.normalizedValuePath = $classification.normalizedPath
        $report.expectedNormalizedBridgePath = $classification.expectedNormalizedPath
        $report.regValueLine = $classification.regValueLine
        $exitCode = 0
    } else {
        if ($RemoveOwned) {
            $report.mode = 'remove-owned'
        } else {
            $report.mode = 'inspect'
        }
        if ($RemoveOwned -and $Inspect) {
            throw 'RemoveOwned and Inspect are mutually exclusive.'
        }
        if ($RemoveOwned -and -not $PSBoundParameters.ContainsKey('ExpectedInstallDir')) {
            throw 'ExpectedInstallDir is required with -RemoveOwned.'
        }

        $validatedDir = $null
        $expectedBridgePath = $null
        if ($PSBoundParameters.ContainsKey('ExpectedInstallDir')) {
            $validatedDir = Resolve-ExpectedInstallDir -Value $ExpectedInstallDir
            $expectedBridgePath = Get-ExpectedBridgePath -InstallDir $validatedDir
            $report.expectedInstallDir = $validatedDir
            $report.expectedBridgePath = $expectedBridgePath
        }

        $baseKey = $null
        try {
            $baseKey = [Microsoft.Win32.RegistryKey]::OpenBaseKey(
                [Microsoft.Win32.RegistryHive]::LocalMachine,
                [Microsoft.Win32.RegistryView]::Registry64
            )
            $read = Read-IfeoValue -BaseKey $baseKey
        } finally {
            if ($null -ne $baseKey) {
                $baseKey.Dispose()
            }
        }

        if ($read.Error) {
            $report.classification = 'unreadable'
            $report.classificationReason = $read.Error
            throw ('Cannot read the IFEO value: ' + $read.Error)
        }

        $report.keyExists = $read.KeyExists
        $report.valuePresent = $read.ValuePresent
        $report.valueNameActual = $read.ValueName
        if ($null -ne $read.Kind) {
            $report.valueKind = [string]$read.Kind
        }
        if ($read.ValuePresent -and $read.Kind -eq [Microsoft.Win32.RegistryValueKind]::String) {
            $text = [string]$read.Data
            if ($text.Length -le $script:MaxValueLength) {
                $report.originalValue = $text
            }
        }

        if (-not $read.KeyExists) {
            $report.classification = 'absent'
            $report.classificationReason = 'The taskmgr.exe IFEO key does not exist.'
        } elseif (-not $read.ValuePresent) {
            $report.classification = 'absent'
            $report.classificationReason = 'The Debugger value does not exist.'
        } elseif ($read.Kind -ne [Microsoft.Win32.RegistryValueKind]::String) {
            $report.classification = 'foreign'
            $report.classificationReason = 'The Debugger value is not REG_SZ; it will not be removed.'
        } elseif ([string]::IsNullOrEmpty([string]$read.Data)) {
            $report.classification = 'foreign'
            $report.classificationReason = 'The Debugger value is empty; it will not be removed.'
        } elseif ($null -eq $validatedDir) {
            $report.classification = 'unassessed'
            $report.classificationReason = 'ExpectedInstallDir was not supplied, so ownership cannot be proven.'
        } else {
            $classification = Get-DebuggerClassification -Value ([string]$read.Data) -ExpectedInstallDir $validatedDir
            $report.classification = $classification.classification
            $report.classificationReason = $classification.reason
            $report.trimmedValue = $classification.trimmedValue
            $report.pathText = $classification.pathText
            $report.normalizedValuePath = $classification.normalizedPath
            $report.expectedNormalizedBridgePath = $classification.expectedNormalizedPath
            $report.regValueLine = $classification.regValueLine
        }

        if (-not $RemoveOwned) {
            $report.action = 'none'
            $report.removed = $false
            $exitCode = 0
        } elseif ($report.classification -ne 'owned') {
            $report.action = 'none'
            $report.removed = $false
            $exitCode = 0
        } else {
            if (-not $isElevated -and -not $isWhatIf) {
                throw 'Administrator rights are required to remove the machine-wide IFEO Debugger value. Run this script from an elevated Windows PowerShell 5.1 session.'
            }

            $target = 'HKLM\' + $script:IfeoKey + ' value "' + $read.ValueName + '"'
            $action = 'Delete the exactly Task-owned IFEO Debugger value after writing a .reg backup; the IFEO key itself is preserved'
            if (-not $PSCmdlet.ShouldProcess($target, $action)) {
                if ($isWhatIf) {
                    $report.action = 'whatif'
                } else {
                    $report.action = 'declined'
                }
                $report.removed = $false
                $exitCode = 0
            } else {
                Invoke-OwnedRemoval -Snapshot $read -ValidatedDir $validatedDir -ExpectedBridgePath $expectedBridgePath -Report $report
                $exitCode = 0
            }
        }
    }
} catch {
    Add-Error -Report $report -Message $_.Exception.Message
    $exitCode = 1
}

$report | ConvertTo-Json -Depth 10
exit $exitCode
