'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {endpoint}=require('./site-v2-transport.cjs');
const validFile=name=>typeof name==='string' && name.length<2048 && path.isAbsolute(name) &&
  !/^[/\\]{2}/.test(name) && !name.includes('\0') && path.extname(name).toLowerCase()==='.notchshare';
function read(name) {
  if(!validFile(name))throw Error('invalid_pairing');
  const st=fs.lstatSync(name);
  if(!st.isFile()||st.size>4096)throw Error('invalid_pairing');
  const fd=fs.openSync(name,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
  try{
    const data=Buffer.alloc(4097);
    const actual=fs.fstatSync(fd);
    if(!actual.isFile()||actual.size>4096||actual.ino!==st.ino||actual.dev!==st.dev)throw Error('invalid_pairing');
    const count=fs.readSync(fd,data,0,data.length,0);
    if(count>4096||actual.size!==count)throw Error('invalid_pairing');
    const obj=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(data.subarray(0,count)));
    if(obj?.schema!=='notchshare.connect.v2'||typeof obj.code!=='string'||!/^[a-zA-Z0-9_-]{4,96}$/.test(obj.code))throw Error('invalid_pairing');
    const url=new URL(endpoint(obj.endpoint));
    if(url.port)throw Error('invalid_endpoint');
    return {endpoint:url.href,code:obj.code};
  }finally{fs.closeSync(fd);}
}
// File associations pass a path, never a bearer token or a one-time code on the command line.
let pending='', handler;
function observe(app,argv) {
  const queue=name=>{
    if(!validFile(name))return;
    if(handler)handler(name);
    else pending=name;
  };
  queue(argv.find(validFile));
  app.on('open-file',(e,file)=>{if(validFile(file)){e.preventDefault();queue(file);}});
  app.on('second-instance',(_e,args)=>queue(args.find(validFile)));
}
function bind({app,dialog,center,open,locked}) {
  const zh=app.getLocale().startsWith('zh');
  let running=false;
  async function connect(name) {
    if(running||locked())throw Error('site_busy');
    running=true;
    try{
      if(!name){
        const selected=await dialog.showOpenDialog({properties:['openFile'],filters:[{name:'NotchShare',extensions:['notchshare']}]});
        if(selected.canceled)return false;
        name=selected.filePaths[0];
      }
      const invite=read(name);
      if(locked())return false;
      const permission=await dialog.showMessageBox({type:'question',title:'NotchShare',
        message:zh?'连接到这个网站？':'Connect this website?',
        detail:invite.endpoint+'\n\n'+(zh?'请核对域名。继续会使用一次性配对码。网站需要处理审批或手填验证码时，再选择允许互动。':
          'Check the domain. Continuing uses a one-time code. Only allow tasks for manual verification or approval.'),
        buttons:zh?['取消','只读状态','允许互动']:['Cancel','Status only','Allow tasks'],defaultId:1,cancelId:0});
      if(![1,2].includes(permission.response)||locked())return false;
      const preview=await center.preview({...invite,canAct:permission.response===2});
      if(locked())return false;
      const response=await dialog.showMessageBox({type:'question',title:'NotchShare',
        message:zh?'确认保存连接？':'Save connection?',
        detail:invite.endpoint+'\n'+preview.name+' · '+preview.status.length+(zh?' 项状态':' status items')+
          ' · '+(preview.canAct?(zh?'允许互动':'Tasks enabled'):(zh?'只读':'Read only')),
        buttons:zh?['取消','保存']:['Cancel','Save'],defaultId:1,cancelId:0});
      if(response.response!==1||locked()){center.previews.delete(preview.id);return false;}
      center.save({id:preview.id});open({page:'server',view:'sites',activate:true});
      return true;
    }finally{running=false;}
  }
  handler=name=>{
    if(locked()||running)return;
    void connect(name).catch(()=>dialog.showErrorBox('NotchShare',zh?'连接文件无效、网站已连接或授权已过期。请在网站重新生成连接文件。':
      'Invalid file, already connected, or expired grant. Generate a new connection file on the website.'));
  };
  if(pending){const file=pending;pending='';handler(file);}
  return {connect:()=>connect(),close:()=>{handler=undefined;pending='';}};
}
module.exports={validFile,read,observe,bind};
