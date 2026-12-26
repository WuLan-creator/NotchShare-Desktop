param([ValidateSet('Inspect','Enable','Disable')][string]$Mode='Inspect',[string]$Result)
$ErrorActionPreference='Stop'
$terminal='HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server'
$tcp=$terminal+'\WinStations\RDP-Tcp'
$names=@('NotchShare-RDP-loopback','NotchShare-RDP-block-network','NotchShare-RDP-block-udp')
$stateDir=Join-Path $env:ProgramData 'NotchShare\RdpHost'
$stateFile=Join-Path $stateDir 'original.json'
function Inspect-Host {
    if((Get-ItemProperty -LiteralPath $terminal).fDenyTSConnections -ne 0){throw 'remote_host_unavailable'}
    if((Get-ItemProperty -LiteralPath $tcp).UserAuthentication -ne 1 -or (Get-ItemProperty -LiteralPath $tcp).PortNumber -ne 3389){throw 'remote_host_unavailable'}
    if(@(Get-NetFirewallProfile | Where-Object {-not $_.Enabled}).Count){throw 'remote_firewall'}
    foreach($name in $names){
        $rule=Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue
        if(-not $rule -or $rule.Enabled -ne 'True' -or $rule.Direction -ne 'Inbound' -or $rule.Profile -ne 'Any'){throw 'remote_firewall'}
    }
    $allow=Get-NetFirewallRule -Name $names[0];$block=Get-NetFirewallRule -Name $names[1];$udp=Get-NetFirewallRule -Name $names[2]
    if($allow.Action -ne 'Allow' -or $block.Action -ne 'Block' -or $udp.Action -ne 'Block'){throw 'remote_firewall'}
    foreach($name in $names){$p=Get-NetFirewallRule -Name $name | Get-NetFirewallPortFilter;if([string]$p.LocalPort -ne '3389'){throw 'remote_firewall'}}
    $a=$allow | Get-NetFirewallAddressFilter
    if([string]$a.RemoteAddress -ne '127.0.0.1'){throw 'remote_firewall'}
    $blocked=@(($block | Get-NetFirewallAddressFilter).RemoteAddress)
    foreach($range in @('0.0.0.0-126.255.255.255','128.0.0.0-255.255.255.255','::/1','8000::/1')){if($range -notin $blocked){throw 'remote_firewall'}}
    # A Node/Electron-launched Windows PowerShell can have no Cert: provider.
    # Read the native store directly instead of relying on a shell profile/drive.
    $store=New-Object Security.Cryptography.X509Certificates.X509Store('Remote Desktop','LocalMachine')
    try {
        $store.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
        $cert=$store.Certificates | Where-Object {$_.NotAfter -gt (Get-Date)} | Sort-Object NotAfter -Descending | Select-Object -First 1
        if(-not $cert){throw 'remote_certificate'}
        $sha=[Security.Cryptography.SHA256]::Create();try{$pin=([BitConverter]::ToString($sha.ComputeHash($cert.RawData))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
    } finally {$store.Close()}
    return @{ready=$true;certificate=$pin}
}
function Restore-Host {
    if(-not (Test-Path -LiteralPath $stateFile)){throw 'remote_host_unavailable'}
    $s=Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
    if($s.owner -ne 'NotchShare-RDP-v1' -or $s.deny -notin @(0,1)){throw 'remote_setup_failed'}
    # Known fixed setting and owned rule names only; never execute paths from state.
    Set-ItemProperty -LiteralPath $terminal -Name fDenyTSConnections -Value ([int]$s.deny)
    foreach($name in $names){Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule}
    Remove-Item -LiteralPath $stateFile
}
try {
    if($Mode -eq 'Inspect'){$answer=Inspect-Host}
    else {
        $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
        if(-not ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'remote_setup_failed'}
        if($Mode -eq 'Disable'){Restore-Host;$answer=@{ready=$false}}
        else {
            if((Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').EditionID -notmatch 'Professional|Enterprise|Education'){throw 'remote_host_unavailable'}
            if((Get-ItemProperty -LiteralPath $tcp).UserAuthentication -ne 1 -or (Get-ItemProperty -LiteralPath $tcp).PortNumber -ne 3389){throw 'remote_host_unavailable'}
            if(@(Get-NetFirewallProfile | Where-Object {-not $_.Enabled}).Count){throw 'remote_firewall'}
            if(-not (Test-Path -LiteralPath $stateFile)){
                foreach($name in $names){if(Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue){throw 'remote_firewall'}}
                New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
                & icacls.exe $stateDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
                if($LASTEXITCODE -ne 0){throw 'remote_setup_failed'}
                @{owner='NotchShare-RDP-v1';deny=[int](Get-ItemProperty -LiteralPath $terminal).fDenyTSConnections} | ConvertTo-Json | Set-Content -LiteralPath $stateFile -Encoding UTF8
                try {
                    New-NetFirewallRule -Name $names[1] -DisplayName $names[1] -Direction Inbound -Action Block -Protocol TCP -LocalPort 3389 -RemoteAddress @('0.0.0.0-126.255.255.255','128.0.0.0-255.255.255.255','::/1','8000::/1') -Profile Any | Out-Null
                    New-NetFirewallRule -Name $names[2] -DisplayName $names[2] -Direction Inbound -Action Block -Protocol UDP -LocalPort 3389 -RemoteAddress Any -Profile Any | Out-Null
                    New-NetFirewallRule -Name $names[0] -DisplayName $names[0] -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3389 -RemoteAddress '127.0.0.1' -Profile Any | Out-Null
                    Set-ItemProperty -LiteralPath $terminal -Name fDenyTSConnections -Value 0
                    Start-Service TermService
                    $answer=Inspect-Host
                } catch {Restore-Host;throw}
            } else {Start-Service TermService;$answer=Inspect-Host}
        }
    }
} catch {$code=$_.Exception.Message;if($code -notmatch '^remote_[a-z_]+$'){$code='remote_setup_failed'};$answer=@{ready=$false;error=$code}}
$json=$answer | ConvertTo-Json -Compress
if($Result){[IO.File]::WriteAllText($Result,$json,(New-Object Text.UTF8Encoding($false)))}else{$json}
