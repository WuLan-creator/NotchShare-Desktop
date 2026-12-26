// Build once for both Electron main processes. No native addons or install scripts.
import {build} from 'esbuild';
import {builtinModules} from 'node:module';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const here=path.dirname(fileURLToPath(import.meta.url)),dest=path.resolve(here,'../../../ui/vendor/ssh-hostkey');
const result=await build({absWorkingDir:here,stdin:{contents:"module.exports={Client:require('ssh2/lib/client.js')};",resolveDir:here},
  bundle:true,platform:'node',format:'cjs',target:'node20',minify:true,legalComments:'inline',
  write:false,metafile:true,plugins:[{name:'no-optional-native',setup(b){
    b.onResolve({filter:/^(cpu-features|\.\/crypto\/build\/Release\/sshcrypto\.node)$/},()=>({path:'unavailable',namespace:'optional'}));
    b.onLoad({filter:/.*/,namespace:'optional'},()=>({contents:"throw Error('Optional native addon disabled');"}));
  }}]});
for(const output of Object.values(result.metafile.outputs)){
  for(const i of output.imports)if(!builtinModules.includes(i.path.replace(/^node:/,'')))throw Error('unbundled import '+i.path);
}
const licenseDir=path.join(dest,'licenses');await mkdir(licenseDir,{recursive:true});
const packages=[...new Set(Object.keys(result.metafile.inputs).map(s=>s.match(/^node_modules\/([^/]+)/)?.[1]).filter(Boolean))].sort();
const versions={};
for(const name of packages){
  const dir=path.join(here,'node_modules',name),meta=JSON.parse(await readFile(path.join(dir,'package.json'),'utf8'));
  versions[name]=meta.version;
  const license=(await readFile(path.join(dir,'LICENSE'),'utf8')).replaceAll('\r\n','\n');
  await writeFile(path.join(licenseDir,name+'.txt'),license);
}
const bytes=result.outputFiles[0].contents;
await writeFile(path.join(dest,'ssh2-probe.cjs'),bytes);
await writeFile(path.join(dest,'inventory.json'),JSON.stringify({packages:versions,sha256:createHash('sha256').update(bytes).digest('hex')},null,2)+'\n');
