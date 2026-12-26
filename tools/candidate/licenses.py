"""Collect dependency metadata and license texts, never third-party source."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess


def collect(root, destination):
    destination=Path(destination);destination.mkdir(exist_ok=True)
    local=Path(root)/'.tools/cargo/bin/cargo.exe'
    cargo=str(local) if local.exists() else 'cargo'
    env=os.environ.copy()
    if local.exists():
        env['CARGO_HOME']=str(Path(root)/'.tools/cargo')
        env['RUSTUP_HOME']=str(Path(root)/'.tools/rustup')
    metadata=json.loads(subprocess.check_output([cargo,'metadata','--locked','--format-version','1'],cwd=str(root),env=env))
    packages=[]
    # Keep a per-component index while storing byte-identical notices only once.
    # Older installed supervisors enforce a hard 4096-member archive limit.
    shared={}
    for package in metadata['packages']:
        name=package['name']+'-'+package['version'];manifest=Path(package['manifest_path'])
        texts=[]
        if manifest.parent.is_dir():
            for file in sorted(manifest.parent.iterdir()):
                if file.is_file() and file.name.upper().startswith(('LICENSE','LICENCE','COPYING','NOTICE')):
                    data=file.read_bytes()
                    digest=hashlib.sha256(data).hexdigest()
                    if digest not in shared:
                        output=destination/'rust'/(digest+'.txt')
                        output.parent.mkdir(parents=True,exist_ok=True)
                        output.write_bytes(data)
                        shared[digest]=output.relative_to(destination).as_posix()
                    texts.append(shared[digest])
        packages.append({'name':package['name'],'version':package['version'],'license':package.get('license'),'repository':package.get('repository'),'license_texts':texts})
    for package in ['react','react-dom','scheduler','framer-motion','motion-dom','motion-utils','tslib','ws']:
        candidates=[p for pattern in ['LICENSE','LICENSE.md','LICENSE.txt'] for p in (Path(root)/'node_modules/.pnpm').glob(package+'@*/node_modules/'+package+'/'+pattern)]
        if not candidates:raise ValueError('missing_framework_license_'+package)
        for file in candidates:
            info=json.loads((file.parent/'package.json').read_text(encoding='utf-8'))
            output=destination/('node-'+package+'-'+info['version']+'-LICENSE');shutil.copyfile(str(file),str(output))
            packages.append({'name':package,'version':info['version'],'license':info.get('license'),'license_texts':[output.name]})
    vendor=Path(root)/'ui/vendor/quick-pill/LICENSE'
    if vendor.is_file():
        output=destination/'Quick-Pill-LICENSE';shutil.copyfile(vendor,output)
        packages.append({'name':'Quick Pill adapted visual shell','version':'5.5.1','license':'MIT','repository':'https://github.com/nabil24024004/Quick-Pill-Dynamic-Island-for-Windows','commit':'0200e4924eae6bacdbcf4eed1d4a51bc7c1029af','license_texts':[output.name]})
    (destination/'components.json').write_text(json.dumps({'format':'NotchShare component inventory v1','scope':'Cargo lock graph plus bundled UI frameworks; native runtime notices included separately','components':packages},indent=2),encoding='utf-8')
