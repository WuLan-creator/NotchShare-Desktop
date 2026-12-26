import {spawnSync} from 'node:child_process';
import {copyFileSync,readdirSync,mkdirSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),upstream=path.join(root,'ui/eisland');
const vite=path.join(upstream,'node_modules/electron-vite/bin/electron-vite.js');
if(!existsSync(vite)){
 const bin=path.dirname(process.execPath),cli=[path.join(bin,'node_modules/npm/bin/npm-cli.js'),path.join(bin,'../lib/node_modules/npm/bin/npm-cli.js')].find(existsSync);
 if(!cli)throw Error('npm required to install pinned eIsland dependencies');
 const installed=spawnSync(process.execPath,[cli,'ci','--ignore-scripts','--force','--no-audit','--no-fund'],{cwd:upstream,stdio:'inherit',windowsHide:true});
 if(installed.status!==0)process.exit(installed.status||1);
}
const result=spawnSync(process.execPath,[vite,'build'],{cwd:upstream,stdio:'inherit',windowsHide:true});
if(result.status!==0)process.exit(result.status||1);
function copyAudio(source,destination){mkdirSync(destination,{recursive:true});for(const item of readdirSync(source,{withFileTypes:true})){const from=path.join(source,item.name),to=path.join(destination,item.name);if(item.isDirectory())copyAudio(from,to);else copyFileSync(from,to);}}
copyAudio(path.join(upstream,'notchshare-resources/audio'),path.join(upstream,'out/renderer/audio'));
