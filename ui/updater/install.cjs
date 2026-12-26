'use strict';
// The initial installer contains the same signed archive as an in-app update.
// This bootstrap never loads a program or account profile from a download URL.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {verify,verifyFile,extract,atomic}=require('./common.cjs');
const stat=file=>fs.lstatSync(file,{throwIfNoEntry:false});
function folder(dir){
  fs.mkdirSync(dir,{mode:0o700,recursive:true});
  const info=stat(dir);
  if(!info?.isDirectory()||info.isSymbolicLink()||
      (process.platform!=='win32'&&(info.uid!==process.getuid()||(info.mode&0o022))))throw Error('unsafe_install_directory');
}
function sameOrWrite(file,bytes,mode=0o600){
  const st=stat(file);
  if(st){
    if(!st.isFile()||st.isSymbolicLink())throw Error('unsafe_install_file');
    if(st.size===bytes.length&&fs.readFileSync(file).equals(bytes))return;
  }
  const tmp=file+'.'+crypto.randomUUID()+'.tmp';
  try{fs.writeFileSync(tmp,bytes,{flag:'wx',mode});fs.renameSync(tmp,file);}
  finally{fs.rmSync(tmp,{force:true});}
}
function provision(root,kit,executable){
  if(!path.isAbsolute(root)||!path.isAbsolute(kit)||!path.isAbsolute(executable)||/[\r\n]/.test(executable))
    throw Error('unsafe_install_path');
  const key=fs.readFileSync(path.join(kit,'release-public.pem'));
  const {manifest,asset}=verify(JSON.parse(fs.readFileSync(path.join(kit,'manifest.json'),'utf8')),key,
    {current:0,platform:process.platform,arch:process.arch,runtime:process.versions.electron||'45.2.1'});
  if(manifest.channel!=='desktop')throw Error('wrong_channel');
  folder(root);
  const pointer=path.join(root,'current.json'),trust=path.join(root,'release-public.pem');
  const current=stat(pointer);
  if(current&&!current.isFile())throw Error('unsafe_install_file');
  if(stat(trust)&&(!stat(trust).isFile()||!fs.readFileSync(trust).equals(key)))throw Error('different_release_key');
  const previous=current?JSON.parse(fs.readFileSync(pointer,'utf8')).version:0;
  if(!Number.isSafeInteger(previous)||previous<0)throw Error('invalid_version');
  const runtime=path.join(root,'runtime'),versions=path.join(root,'releases');
  folder(runtime);folder(versions);
  if(process.platform!=='win32'){
    // A symlink to Electron loses the real helper bundle location on macOS.
    const quoted="'"+executable.replaceAll("'","'\\''")+"'";
    sameOrWrite(path.join(runtime,'electron'),Buffer.from('#!/bin/sh\nexec '+quoted+' "$@"\n'),0o755);
  }
  if(previous>=manifest.version&&stat(path.join(versions,String(previous)))?.isDirectory())return previous;
  if(previous>manifest.version)throw Error('newer_release_missing');
  if(stat(path.join(root,'.update.lock')))throw Error('update_busy');
  const archive=path.join(kit,'application.tar.gz');
  verifyFile(archive,asset);
  const dir=path.join(versions,String(manifest.version)),temp=fs.mkdtempSync(path.join(versions,'.bootstrap-'));
  try{
    const candidate=extract(archive,path.join(temp,'app'));
    const entry=path.join(candidate,'ui/eisland/out/renderer/html/Workspace.html');
    if(!stat(entry)?.isFile())throw Error('incomplete_release');
    if(stat(dir)){
      // Another simultaneous first launch may have completed publishing the same tree.
      if(!stat(dir).isDirectory())throw Error('unsafe_install_file');
      for(const rel of fs.readdirSync(candidate,{recursive:true})){
        const src=path.join(candidate,rel),dest=path.join(dir,rel);
        const st=stat(src),other=stat(dest);
        if(!other||other.isSymbolicLink()||st.isFile()!==other.isFile()||
          (st.isFile()&&(!fs.readFileSync(src).equals(fs.readFileSync(dest)))))throw Error('existing_release_differs');
      }
    }else fs.renameSync(candidate,dir);
    sameOrWrite(trust,key);
    atomic(path.join(root,'public-channel.json'),{channel:'desktop'});
    atomic(path.join(root,'release-info.json'),{version:manifest.version,platform:asset.platform,arch:asset.arch,runtime:asset.runtime,ipc:1});
    atomic(pointer,{version:manifest.version,previous:previous||null});
    return manifest.version;
  }finally{
    if(path.dirname(temp)===versions&&path.basename(temp).startsWith('.bootstrap-'))fs.rmSync(temp,{recursive:true,force:true});
  }
}
module.exports={provision};
