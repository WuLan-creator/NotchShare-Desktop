'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFile}=require('node:child_process'),{promisify}=require('node:util');
const execute=promisify(execFile);
const names=['Install-Host.ps1','LICENSE','NotchHostService.exe','THIRD_PARTY_LICENSES.txt','THIRD_PARTY_NOTICES.md','host-network.exe','rdp-host.ps1'];
function verify(bundle,key){
  try{
    const raw=fs.readFileSync(path.join(bundle,'manifest.json'));if(raw.length>65536)throw new Error();
    const envelope=JSON.parse(raw),payload=Buffer.from(envelope.payload,'base64'),signature=Buffer.from(envelope.signature,'base64');
    if(signature.length!==64||!crypto.verify(null,payload,key,signature))throw new Error();
    const m=JSON.parse(payload);if(m.schema!==1||m.role!=='hostd'||m.protocol!==1||m.platform!=='win32-x64'||!Number.isSafeInteger(m.version)||m.version<1||Object.keys(m.files).sort().join('|')!==names.join('|'))throw new Error();
    for(const name of names){const file=path.join(bundle,name),s=fs.lstatSync(file),entry=m.files[name];if(!s.isFile()||s.isSymbolicLink()||s.size>64*1024*1024||s.size!==entry.size||!/^[a-f0-9]{64}$/.test(entry.sha256)||crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==entry.sha256)throw new Error();}
    return {manifest:m,hash:crypto.createHash('sha256').update(raw).digest('hex')};
  }catch{throw new Error('host_bundle_invalid');}
}
const literal=s=>"'"+s.replaceAll("'","''")+"'";
function bootstrap(bundle,checked,identity,mode,restoreRdp){
  const source=path.join(bundle,'Install-Host.ps1'),hash=checked.manifest.files['Install-Host.ps1'].sha256;
  if(!['Install','Disable'].includes(mode))throw new Error('host_install_failed');
  return [
    "$ErrorActionPreference='Stop'",
    "$root=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'NotchShare Hostd'",
    "if(Test-Path -LiteralPath $root){if((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint){exit 1};$marker=Join-Path $root 'installation.json';if(Test-Path -LiteralPath $marker){if((Get-Content -LiteralPath $marker -Raw|ConvertFrom-Json).owner -ne 'NotchShare-hostd-v1'){exit 1}}elseif(@(Get-ChildItem -LiteralPath $root|Where-Object {$_.Name -notmatch '^installer-v\\d+\\.ps1$'}).Count){exit 1}}",
    'New-Item -ItemType Directory -Path $root -Force|Out-Null',
    '$acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetAccessRuleProtection($true,$false)',
    "$acl.SetOwner((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')))",
    "foreach($sid in @('S-1-5-18','S-1-5-32-544')){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($sid)),'FullControl','ContainerInherit,ObjectInherit','None','Allow')))}",
    "$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-545')),'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow')))",
    'Set-Acl -LiteralPath $root -AclObject $acl',
    `$script=Join-Path $root 'installer-v${checked.manifest.version}.ps1'`,
    `Copy-Item -LiteralPath ${literal(source)} -Destination $script -Force`,
    `if((Get-FileHash -LiteralPath $script -Algorithm SHA256).Hash.ToLowerInvariant() -ne ${literal(hash)}){exit 1}`,
    `& $script -Mode ${mode} -Bundle ${literal(bundle)} -ExpectedManifest ${literal(checked.hash)} -OwnerSid ${literal(identity.sid)} -UserName ${literal(identity.name)}${restoreRdp?' -RestoreRdp':''}`,
    'exit $LASTEXITCODE'
  ].join(';');
}
class HostInstaller {
  constructor({installRoot=process.env.NOTCH_INSTALL_ROOT||'',bundle=path.resolve(__dirname,'../../components/hostd'),run=execute}={}){Object.assign(this,{installRoot,bundle,run});}
  installed(){return process.platform==='win32'&&fs.existsSync(path.join(process.env.ProgramData||'C:/ProgramData','NotchShare Hostd/state/public.json'));}
  async apply(mode='Install',restoreRdp=false){
    if(!['Install','Disable'].includes(mode))throw new Error('host_install_failed');
    const checked=verify(this.bundle,fs.readFileSync(path.join(this.installRoot,'release-public.pem')));
    const powershell=path.join(process.env.SystemRoot||'C:/Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
    const identify="[Console]::OutputEncoding=[Text.Encoding]::UTF8;$i=[Security.Principal.WindowsIdentity]::GetCurrent();@{sid=$i.User.Value;name=$i.Name}|ConvertTo-Json -Compress";
    const {stdout}=await this.run(powershell,['-NoProfile','-EncodedCommand',Buffer.from(identify,'utf16le').toString('base64')],{windowsHide:true});
    const identity=JSON.parse(stdout.replace(/^\uFEFF/,''));if(!/^S-1-5-21-(\d+-){3}\d+$/.test(identity.sid)||typeof identity.name!=='string'||identity.name.length>256||/[\x00-\x1f]/.test(identity.name))throw new Error('host_install_failed');
    const encoded=Buffer.from(bootstrap(this.bundle,checked,identity,mode,restoreRdp),'utf16le').toString('base64');
    const command=`$p=Start-Process -FilePath ${literal(powershell)} -ArgumentList @('-NoProfile','-EncodedCommand',${literal(encoded)}) -Verb RunAs -WindowStyle Hidden -PassThru;$p.WaitForExit();[Console]::WriteLine($p.ExitCode);`;
    const result=await this.run(powershell,['-NoProfile','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{windowsHide:true});
    if(result.stdout.trim()!=='0')throw new Error('host_install_failed');return true;
  }
}
module.exports={HostInstaller,verify,bootstrap};
