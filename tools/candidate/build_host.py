"""Build a separately signed Windows host component from committed source."""
import argparse, hashlib, json, os
from pathlib import Path
import shutil, subprocess, tempfile
from licenses import collect
ROOT=Path(__file__).resolve().parents[2]

def main():
    p=argparse.ArgumentParser()
    p.add_argument('--version',type=int,required=True)
    p.add_argument('--private-key',type=Path,default=ROOT/'.local/release-signing/release-private.pem')
    p.add_argument('--public-key',type=Path,default=ROOT/'.local/release-signing/release-public.pem')
    a=p.parse_args()
    private_key=a.private_key.resolve(strict=True)
    public_key=a.public_key.resolve(strict=True)
    if os.name!='nt' or a.version<1:raise ValueError('windows_host_component_required')
    if subprocess.check_output(['git','status','--porcelain'],cwd=ROOT).strip():raise ValueError('commit_before_host_build')
    commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT).decode().strip()
    out=ROOT/'artifacts/hostd'/str(a.version)
    if out.exists():raise ValueError('immutable_host_version_exists')
    pointer=out.parent/'current.json'
    if pointer.exists() and json.loads(pointer.read_text())['version']>=a.version:raise ValueError('host_version_must_increase')
    env=os.environ.copy()
    local=ROOT/'.tools/cargo/bin/cargo.exe'
    if local.exists():
        env.update(CARGO_HOME=str(ROOT/'.tools/cargo'),RUSTUP_HOME=str(ROOT/'.tools/rustup'))
    (ROOT/'.local').mkdir(exist_ok=True)
    target=Path(env.get('CARGO_TARGET_DIR',ROOT/'target'))
    subprocess.run([str(local) if local.exists() else 'cargo','build','--release','--locked','--bin','host-network'],cwd=ROOT,env=env,check=True)
    out.mkdir(parents=True)
    subprocess.run([str(Path(os.environ['WINDIR'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),'/nologo','/target:exe','/platform:x64','/reference:System.ServiceProcess.dll','/reference:System.Web.Extensions.dll','/reference:System.Security.dll','/out:'+str(out/'NotchHostService.exe'),str(ROOT/'platform/windows/hostd/HostService.cs')],cwd=ROOT,check=True)
    for source,name in [(target/'release/host-network.exe','host-network.exe'),(ROOT/'ui/app/rdp-host.ps1','rdp-host.ps1'),(ROOT/'platform/windows/hostd/Install-Host.ps1','Install-Host.ps1'),(ROOT/'LICENSE','LICENSE'),(ROOT/'THIRD_PARTY_NOTICES.md','THIRD_PARTY_NOTICES.md')]:shutil.copyfile(source,out/name)
    with tempfile.TemporaryDirectory(prefix='hostd-licenses-',dir=ROOT/'.local') as temp:
        directory=Path(temp).resolve()
        if directory.parent!=(ROOT/'.local').resolve():raise ValueError('license_workspace_escape')
        collect(ROOT,directory)
        with (out/'THIRD_PARTY_LICENSES.txt').open('wb') as writer:
            for file in sorted(directory.rglob('*')):
                if file.is_file():
                    writer.write(('\n\n===== '+file.relative_to(directory).as_posix()+' =====\n').encode())
                    writer.write(file.read_bytes());writer.write(b'\n')
    names=['Install-Host.ps1','LICENSE','NotchHostService.exe','THIRD_PARTY_LICENSES.txt','THIRD_PARTY_NOTICES.md','host-network.exe','rdp-host.ps1']
    manifest={'schema':1,'role':'hostd','version':a.version,'protocol':1,'platform':'win32-x64','source_commit':commit,'files':{name:{'size':(out/name).stat().st_size,'sha256':hashlib.sha256((out/name).read_bytes()).hexdigest()} for name in names}}
    signer="const fs=require('node:fs'),crypto=require('node:crypto');let raw='';process.stdin.on('data',x=>raw+=x);process.stdin.on('end',()=>{const data=Buffer.from(raw);const signature=crypto.sign(null,data,fs.readFileSync(process.argv[1]));process.stdout.write(JSON.stringify({payload:data.toString('base64'),signature:signature.toString('base64')}));});"
    envelope=subprocess.check_output(['node','-e',signer,str(private_key)],input=json.dumps(manifest).encode(),cwd=ROOT)
    (out/'manifest.json').write_bytes(envelope)
    verifier="const fs=require('node:fs');require(process.argv[1]).verify(process.argv[2],fs.readFileSync(process.argv[3]));"
    subprocess.run(['node','-e',verifier,str(ROOT/'ui/app/host-installer.cjs'),str(out),str(public_key)],cwd=ROOT,check=True)
    pointer.write_text(json.dumps({'version':a.version,'source_commit':commit}),encoding='utf-8')
    print(json.dumps({'host_version':a.version,'source_commit':commit,'signed':True,'directory':str(out)}))

if __name__=='__main__':main()
