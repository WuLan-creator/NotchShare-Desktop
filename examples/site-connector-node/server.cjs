'use strict';
// A loopback-only example for integrating a service's real approval function.
const http = require('node:http');
const {randomBytes,createHash}=require('node:crypto');
const prefix='/notchshare/v2/';
const since=Date.now();
const code=randomBytes(9).toString('base64url');
const settings={device:null,receipt:null};
const sample={id:'access',revision:1,kind:'approval',title:'演示访问申请',
  expires_at:new Date(since+600000).toISOString(),
  options:[{id:'approve',label:'同意',style:'primary'},{id:'deny',label:'拒绝',style:'danger',confirm:true}]};

async function read(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type']||'')) throw Error('content type');
  const chunks=[];
  let size=0;
  for await (const bytes of req) {
    size+=bytes.length;
    if(size>4096)throw Error('body limit');
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks));
}

const server=http.createServer(async(req,res)=>{
  const reply=(status,data,headers={})=>{
    res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store',...headers});
    return res.end(data===undefined?undefined:JSON.stringify(data));
  };
  try {
    if(req.headers.host!=='127.0.0.1:'+server.address().port || req.headers.origin) return reply(403);
    if(req.method==='POST' && req.url===prefix+'enroll'){
      const body=await read(req);
      if(settings.device || body.code!==code || Date.now()-since>=600000) return reply(401);
      const scopes=body.scopes ?? ['status'];
      if (!Array.isArray(scopes) || !scopes.includes('status') ||
          scopes.some(scope=>scope!=='status' && scope!=='tasks') || new Set(scopes).size!==scopes.length) return reply(400);
      settings.device={token:randomBytes(24).toString('base64url'),scopes};
      return reply(200,settings.device);
    }
    if(!settings.device || req.headers.authorization!=='Bearer '+settings.device.token)return reply(401);
    const canAct=settings.device.scopes.includes('tasks');
    if(req.method==='GET' && req.url===prefix+'snapshot'){
      const time=Date.now();
      const snapshot={schema:'notchshare.site.v2',site:{name:'Node 审批示例'},
        observed_at:new Date(Math.floor(time/30000)*30000).toISOString(),ttl_seconds:120,
        status:[{id:'service',name:'示例服务',state:'ok'}]};
      if(canAct){
        snapshot.tasks=settings.receipt||time>=Date.parse(sample.expires_at)?[]:[sample];
        snapshot.receipts=settings.receipt?[settings.receipt.result]:[];
      }
      const tag='"'+createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')+'"';
      return req.headers['if-none-match']===tag?reply(304,undefined,{ETag:tag}):reply(200,snapshot,{ETag:tag});
    }
    if(req.method==='POST' && req.url===prefix+'action'){
      if(!canAct)return reply(403);
      const {task_id,revision,request_id,option}=await read(req);
      if(task_id!==sample.id || !['approve','deny'].includes(option) || typeof request_id!=='string' ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(request_id)) return reply(400);
      if(settings.receipt){
        const {result,choice}=settings.receipt;
        if(result.request_id!==request_id || choice!==option || result.revision!==revision)return reply(409);
        return reply(202,{accepted:true});
      }
      if(revision!==sample.revision || Date.now()>=Date.parse(sample.expires_at))return reply(410);
      // Replace with the website's authorized, atomic approval operation.
      const state=option==='approve'?'accepted':'rejected';
      settings.receipt={choice:option,result:{task_id,revision,request_id,state}};
      console.log('Sample approval:',state);
      return reply(202,{accepted:true});
    }
    return reply(404);
  } catch {
    if(!res.headersSent && !res.destroyed)reply(400);
  }
});
server.listen(8766,'127.0.0.1',()=>{
  console.log('http://127.0.0.1:8766/notchshare/v2/');
  console.log('Demo pairing code:',code);
});
