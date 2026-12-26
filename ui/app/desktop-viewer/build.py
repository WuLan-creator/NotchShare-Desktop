"""Offline build from the exact official npm source distribution. No npm install scripts."""
import base64
import hashlib
import io
import json
import subprocess
import tarfile
import tempfile
from pathlib import Path, PurePosixPath

HERE = Path(__file__).resolve().parent
VERSION = '1.7.0'
SRI = 'sha512-ucEJOx4T2avIRCleodk7YobZj5O2Ga2AeLfQ69A/yjG9HHba2+PDgwSkN3FttrmG+70ZGx21sElNFouK13RzyA=='

def build():
    data = (HERE / 'vendor' / f'novnc-{VERSION}.tgz').read_bytes()
    if 'sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode() != SRI:
        raise ValueError('noVNC source digest mismatch')
    with tempfile.TemporaryDirectory(prefix='notch-viewer-build-') as tmp:
        dest = Path(tmp)
        with tarfile.open(fileobj=io.BytesIO(data)) as tar:
            manifest = json.load(tar.extractfile('package/package.json'))
            if (manifest['name'], manifest['version'], manifest['license'], manifest['exports']) != ('@novnc/novnc', VERSION, 'MPL-2.0', './core/rfb.js'):
                raise ValueError('unexpected package manifest')
            for entry in tar:
                path = PurePosixPath(entry.name)
                if not entry.isfile() or path.parts[0] != 'package' or '..' in path.parts or '\\' in entry.name or ':' in entry.name:
                    raise ValueError('unexpected tar entry')
                if path.suffix == '.js':
                    output = dest.joinpath(*path.parts[1:])
                    output.parent.mkdir(parents=True, exist_ok=True)
                    output.write_bytes(tar.extractfile(entry).read())
        script = """const esbuild=require('esbuild'),path=require('node:path');
if(esbuild.version!=='0.28.2')throw Error('expected esbuild 0.28.2');
const root=process.argv[1];esbuild.buildSync({entryPoints:['renderer.mjs'],bundle:true,platform:'browser',format:'esm',
target:'chrome110',minify:true,legalComments:'inline',outfile:process.argv[2],
alias:{'@novnc/novnc':path.join(root,'core/rfb.js'),'novnc-logging':path.join(root,'core/util/logging.js')},
banner:{js:'/*! noVNC 1.7.0 | MPL-2.0 | corresponding source and notices in vendor/ */'}});"""
        output = dest / 'viewer.js'
        subprocess.run(['node','-e',script,str(dest),str(output)],cwd=HERE,check=True)
        (HERE / 'viewer.js').write_bytes(output.read_bytes())

if __name__ == '__main__':
    build()
