param([ValidateSet('Install','Disable','Inspect')][string]$Mode='Inspect',[string]$Bundle,[string]$ExpectedManifest,[string]$OwnerSid,[string]$UserName,[switch]$RestoreRdp)
$ErrorActionPreference='Stop'
$serviceName='NotchShareHostd'
$codeRoot=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'NotchShare Hostd'
$dataRoot=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'NotchShare Hostd'
$marker=Join-Path $codeRoot 'installation.json'
$binary=Join-Path $codeRoot 'NotchHostService.exe'
$state=Join-Path $dataRoot 'state'
$ownedRule='NotchShare-hostd-iroh-udp'
$files=@('NotchHostService.exe','host-network.exe','rdp-host.ps1','LICENSE','THIRD_PARTY_NOTICES.md','THIRD_PARTY_LICENSES.txt')
function Is-Admin {$id=[Security.Principal.WindowsIdentity]::GetCurrent();return ([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)}
function Write-Json($path,$value){[IO.File]::WriteAllText($path,($value|ConvertTo-Json -Depth 10 -Compress),(New-Object Text.UTF8Encoding($false)))}
function Assert-Directory($path){if((Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'host_install_path'}}
function Set-DirectoryAcl($path,$serviceSid,$writeState=$false,$publicCode=$false,$traverse=$false){
    Assert-Directory $path
    New-Item -ItemType Directory -Path $path -Force | Out-Null
    $acl=New-Object Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true,$false)
    $admins=New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544');$acl.SetOwner($admins)
    $inherit=[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
    foreach($sid in @('S-1-5-18','S-1-5-32-544')){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($sid)),'FullControl',$inherit,'None','Allow')))}
    if($serviceSid){$rights=if($writeState){'Modify'}else{'ReadAndExecute'};$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($serviceSid,$rights,$inherit,'None','Allow')))}
    if($publicCode){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-545')),'ReadAndExecute',$inherit,'None','Allow')))}
    if($traverse){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($OwnerSid)),'ReadAndExecute','None','None','Allow')))}
    Set-Acl -LiteralPath $path -AclObject $acl
}
function Check-File($file,$entry){
    if(-not(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-Item -LiteralPath $file).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'host_bundle_invalid'}
    if((Get-Item -LiteralPath $file).Length -ne [long]$entry.size -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256){throw 'host_bundle_invalid'}
}
function Set-PrivateFileAcl($path,$serviceSid){
    $acl=New-Object Security.AccessControl.FileSecurity;$acl.SetAccessRuleProtection($true,$false)
    $admins=New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544');$acl.SetOwner($admins)
    foreach($sid in @('S-1-5-18','S-1-5-32-544')){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($sid)),'FullControl','Allow')))}
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($serviceSid,'Read','Allow')))
    Set-Acl -LiteralPath $path -AclObject $acl
}
function Check-OwnedService {
    $svc=Get-CimInstance Win32_Service -Filter "Name='NotchShareHostd'"
    if($svc -and $svc.PathName.Trim() -ne ('"'+$binary+'"')){throw 'host_service_conflict'}
    return $svc
}
function Stop-Owned {
    $svc=Check-OwnedService
    if($svc -and $svc.State -ne 'Stopped'){
        if(Test-Path -LiteralPath (Join-Path $state 'public.json')){$pub=Get-Content -LiteralPath (Join-Path $state 'public.json') -Raw|ConvertFrom-Json;if($pub.session_count -gt 0){throw 'host_busy'}}
        Stop-Service -Name $serviceName
        (Get-Service -Name $serviceName).WaitForStatus('Stopped',[TimeSpan]::FromSeconds(15))
        if($svc.ProcessId -gt 0){Wait-Process -Id $svc.ProcessId -Timeout 5 -ErrorAction SilentlyContinue}
    }
}
try {
    $existing=Check-OwnedService
    if($Mode -eq 'Inspect'){
        @{installed=($null -ne $existing);state=if($existing){$existing.State}else{'Missing'};account=if($existing){$existing.StartName}else{''}}|ConvertTo-Json -Compress
        exit 0
    }
    if(-not(Is-Admin)){throw 'host_admin_required'}
    if($Mode -eq 'Disable'){
        if(-not(Test-Path -LiteralPath $marker) -or (Get-Content -LiteralPath $marker -Raw|ConvertFrom-Json).owner -ne 'NotchShare-hostd-v1'){throw 'host_service_conflict'}
        Stop-Owned
        Set-Service -Name $serviceName -StartupType Disabled
        Get-NetFirewallRule -Name $ownedRule -ErrorAction SilentlyContinue|Disable-NetFirewallRule
        if($RestoreRdp){& (Join-Path $codeRoot 'rdp-host.ps1') -Mode Disable|Out-Null}
        exit 0
    }
    if($OwnerSid -notmatch '^S-1-5-21-(\d+-){3}\d+$' -or $UserName.Length -gt 256 -or $UserName -match '[\x00-\x1f]'){throw 'host_owner_invalid'}
    $bundleRoot=(Resolve-Path -LiteralPath $Bundle).Path
    $envelopeFile=Join-Path $bundleRoot 'manifest.json'
    if($ExpectedManifest -notmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $envelopeFile -Algorithm SHA256).Hash.ToLowerInvariant() -ne $ExpectedManifest){throw 'host_bundle_invalid'}
    $envelope=Get-Content -LiteralPath $envelopeFile -Raw|ConvertFrom-Json
    $manifest=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($envelope.payload))|ConvertFrom-Json
    if($manifest.schema -ne 1 -or $manifest.role -ne 'hostd' -or $manifest.platform -ne 'win32-x64' -or $manifest.version -lt 1){throw 'host_bundle_invalid'}
    foreach($file in $files){Check-File (Join-Path $bundleRoot $file) $manifest.files.$file}
    $oldMarker=$null;$oldConfig=$null;$backup=$null;$wasRunning=$existing -and $existing.State -eq 'Running'
    if(Test-Path -LiteralPath $marker){
        $oldMarker=Get-Content -LiteralPath $marker -Raw|ConvertFrom-Json
        if($oldMarker.owner -ne 'NotchShare-hostd-v1' -or $oldMarker.version -gt $manifest.version){throw 'host_service_conflict'}
        if($oldMarker.version -eq $manifest.version -and $oldMarker.manifest_sha256 -ne $ExpectedManifest){throw 'host_bundle_invalid'}
    }elseif(Test-Path -LiteralPath $codeRoot){$unknown=@(Get-ChildItem -LiteralPath $codeRoot|Where-Object {$_.Name -notmatch '^installer-v\d+\.ps1$'});if($unknown.Count){throw 'host_service_conflict'}}
    if((Test-Path -LiteralPath $dataRoot) -and -not $oldMarker){throw 'host_data_conflict'}
    Set-DirectoryAcl $codeRoot $null $false $true $false
    if(-not $oldMarker){Write-Json $marker @{owner='NotchShare-hostd-v1';version=[int]$manifest.version;source_commit=$manifest.source_commit;manifest_sha256=$ExpectedManifest;state='installing'}}
    if($existing){Stop-Owned}
    if($oldMarker -and $oldMarker.version -lt $manifest.version){
        $backup=Join-Path $codeRoot ('rollback-v'+$oldMarker.version)
        Assert-Directory $backup;New-Item -ItemType Directory -Path $backup -Force|Out-Null
        foreach($file in $files){Copy-Item -LiteralPath (Join-Path $codeRoot $file) -Destination (Join-Path $backup $file)}
        $oldConfig=Get-Content -LiteralPath (Join-Path $dataRoot 'config.json') -Raw
    }
    foreach($file in $files){Copy-Item -LiteralPath (Join-Path $bundleRoot $file) -Destination (Join-Path $codeRoot $file) -Force;Check-File (Join-Path $codeRoot $file) $manifest.files.$file}
    if(-not $existing){New-Service -Name $serviceName -DisplayName 'NotchShare boot remote host' -BinaryPathName ('"'+$binary+'"') -StartupType Manual -DependsOn TermService -Description 'Paired iroh RDP host; no user files or clipboard.'|Out-Null}
    & sc.exe config $serviceName obj= ('NT SERVICE\'+$serviceName)|Out-Null;if($LASTEXITCODE -ne 0){throw 'host_service_account'}
    & sc.exe sidtype $serviceName unrestricted|Out-Null;if($LASTEXITCODE -ne 0){throw 'host_service_account'}
    & sc.exe privs $serviceName SeChangeNotifyPrivilege|Out-Null;if($LASTEXITCODE -ne 0){throw 'host_service_account'}
    if((Check-OwnedService).StartName -ne ('NT SERVICE\'+$serviceName)){throw 'host_service_account'}
    $serviceSid=(New-Object Security.Principal.NTAccount('NT SERVICE',$serviceName)).Translate([Security.Principal.SecurityIdentifier])
    Set-DirectoryAcl $dataRoot $serviceSid $false $false $true
    Set-DirectoryAcl $state $serviceSid $true $false $true
    $configFile=Join-Path $dataRoot 'config.json'
    if(Test-Path -LiteralPath $configFile){$current=Get-Content -LiteralPath $configFile -Raw|ConvertFrom-Json;if($current.owner_sid -ne $OwnerSid){throw 'host_owner_invalid'}}
    Write-Json $configFile @{schema=1;owner_sid=$OwnerSid;username=$UserName;version=[int]$manifest.version}
    Set-PrivateFileAcl $configFile $serviceSid
    $keyFile=Join-Path $dataRoot 'identity.encrypted'
    if(-not(Test-Path -LiteralPath $keyFile)){
        Add-Type -AssemblyName System.Security
        $key=New-Object byte[] 32;$rng=[Security.Cryptography.RandomNumberGenerator]::Create()
        try{$rng.GetBytes($key);$protected=[Security.Cryptography.ProtectedData]::Protect($key,$null,[Security.Cryptography.DataProtectionScope]::LocalMachine);[IO.File]::WriteAllBytes($keyFile,$protected)}finally{[Array]::Clear($key,0,$key.Length);$rng.Dispose()}
    }
    Set-PrivateFileAcl $keyFile $serviceSid
    $rule=Get-NetFirewallRule -Name $ownedRule -ErrorAction SilentlyContinue
    if($rule){$program=($rule|Get-NetFirewallApplicationFilter).Program;if($program -ne (Join-Path $codeRoot 'host-network.exe')){throw 'host_firewall_conflict'};$rule|Enable-NetFirewallRule}
    else{New-NetFirewallRule -Name $ownedRule -DisplayName 'NotchShare boot host iroh' -Direction Inbound -Action Allow -Protocol UDP -Program (Join-Path $codeRoot 'host-network.exe') -Profile Any|Out-Null}
    & sc.exe failure $serviceName reset= 86400 actions= restart/10000/restart/30000/restart/60000|Out-Null;if($LASTEXITCODE -ne 0){throw 'host_service_recovery'}
    & sc.exe failureflag $serviceName 1|Out-Null;if($LASTEXITCODE -ne 0){throw 'host_service_recovery'}
    Write-Json $marker @{owner='NotchShare-hostd-v1';version=[int]$manifest.version;source_commit=$manifest.source_commit;manifest_sha256=$ExpectedManifest}
    Set-Service -Name $serviceName -StartupType Automatic
    try{
        Start-Service -Name $serviceName
        $deadline=(Get-Date).AddSeconds(30);$healthy=$false
        while((Get-Date) -lt $deadline){
            if(Test-Path -LiteralPath (Join-Path $state 'public.json')){$pub=Get-Content -LiteralPath (Join-Path $state 'public.json') -Raw|ConvertFrom-Json;if($pub.ready -and $pub.service_version -eq $manifest.version -and (Check-OwnedService).State -eq 'Running'){$healthy=$true;break}}
            Start-Sleep -Milliseconds 250
        }
        if(-not $healthy){throw 'host_install_failed'}
    }catch{
        Stop-Service -Name $serviceName -ErrorAction SilentlyContinue
        if($backup){foreach($file in $files){Copy-Item -LiteralPath (Join-Path $backup $file) -Destination (Join-Path $codeRoot $file) -Force};Write-Json $marker $oldMarker;[IO.File]::WriteAllText($configFile,$oldConfig,(New-Object Text.UTF8Encoding($false)));if($wasRunning){Start-Service -Name $serviceName}}
        else{Set-Service -Name $serviceName -StartupType Disabled}
        throw 'host_install_failed'
    }
    exit 0
}catch{Write-Error 'NotchShare host setup failed; existing user application remains available.' -ErrorAction Continue;exit 1}
