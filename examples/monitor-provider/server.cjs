'use strict';
// MIT. One read-only reference provider. Node 22+, no npm install.
const http = require('node:http');
const fs = require('node:fs/promises');
const {createHash,timingSafeEqual} = require('node:crypto');
const {parseSnapshot, RESOURCE} = require('../../ui/app/monitor-contract.cjs');
const schema = require('../../ui/app/monitor-v1.schema.json');
const VERSION='2025-11-25', LIMIT=128*1024;
const digest=s=>createHash('sha256').update(s).digest();

function createProvider({sample,origin,base='',secret='',demo=false}) {
  const site=new URL(origin);
  const mcp=base+'/mcp', json=base+'/status.json', manifest=base+'/connection.json';
  if ((!demo && (site.protocol!=='https:' || (!secret || secret.length<24))) ||
      site.origin!==origin || site.username || site.password) throw Error('invalid_provider_configuration');
  const server=http.createServer({maxHeaderSize:8192,requestTimeout:5000,headersTimeout:5000},async(req,res)=>{
    function send(status,data,extra={}) {
      res.writeHead(status,{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
        ...(data!==undefined?{'Content-Type':'application/json; charset=utf-8'}:{}),...extra});
      res.end(data===undefined?undefined:JSON.stringify(data));
    }
    // No CORS. Behind a reverse proxy, preserve the configured Host.
    if (req.headers.host!==site.host || (req.headers.origin && req.headers.origin!==origin)) return send(403);
    if (![mcp,json,manifest,base+'/schema.json'].includes(req.url)) return send(404);
    if (req.url===manifest && req.method==='GET') return send(200,{schema:'notchshare.connection.v1',transport:'mcp',endpoint:origin+mcp});
    if (req.url===base+'/schema.json' && req.method==='GET') return send(200,schema);
    if (secret && !timingSafeEqual(digest(req.headers.authorization||''),digest('Bearer '+secret))) return send(401,undefined,{'WWW-Authenticate':'Bearer'});
    const snapshot=async()=>parseSnapshot(await sample());
    if (req.url===json && req.method==='GET') {
      try{return send(200,await snapshot())}catch{return send(503,{error:'sample_unavailable'})}
    }
    if (req.url!==mcp || req.method!=='POST') return send(405,undefined,{Allow:req.url===mcp?'POST':'GET'});
    if (!(req.headers['content-type']||'').toLowerCase().startsWith('application/json')) return send(415);
    if (req.headers['mcp-protocol-version'] && req.headers['mcp-protocol-version']!==VERSION) return send(400);
    let rpc;
    try{
      let size=0;const chunks=[];
      for await (const b of req) {if((size+=b.length)>8192)return send(413);chunks.push(b)}
      rpc=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }catch{return send(400)}
    if(!rpc||rpc.jsonrpc!=='2.0'||typeof rpc.method!=='string')return send(400);
    if(rpc.id===undefined)return send(202);
    if(typeof rpc.id!=='string'&&!Number.isSafeInteger(rpc.id))return send(400);
    const answer=result=>send(200,{jsonrpc:'2.0',id:rpc.id,result});
    const fail=(code,message)=>send(200,{jsonrpc:'2.0',id:rpc.id,error:{code,message}});
    if(rpc.method==='initialize')return answer({protocolVersion:VERSION,capabilities:{resources:{}},serverInfo:{name:'notchshare-monitor-example',version:'1.0.0'}});
    if(rpc.method==='ping')return answer({});
    if(rpc.method==='resources/list')return answer({resources:[{uri:RESOURCE,name:'Monitor snapshot',mimeType:'application/json'}]});
    if(rpc.method==='resources/read') {
      if(rpc.params?.uri!==RESOURCE)return fail(-32002,'Resource not found');
      try{return answer({contents:[{uri:RESOURCE,mimeType:'application/json',text:JSON.stringify(await snapshot())}]})}
      catch{return fail(-32603,'Sample unavailable')}
    }
    return fail(-32601,'Method not found');
  });
  server.maxConnections=16;server.keepAliveTimeout=1000;server.setTimeout(5000,s=>s.destroy());
  return server;
}

function demoSnapshot() {
  return {schema:'notchshare.monitor.v1',title:'本机演示连接',observed_at:new Date().toISOString(),ttl_seconds:90,items:[
    {id:'uptime',label:'演示进程运行时间',state:'ok',value:Math.floor(process.uptime()),unit:'秒'},
    {id:'memory',label:'演示进程内存',state:'ok',value:Math.round(process.memoryUsage().rss/1048576),unit:'MiB'},
    {id:'business',label:'网站业务数据',state:'unknown',detail:'当前只连接到本机示例，没有接入生产网站。'}
  ]};
}
if(require.main===module) {
  const args=process.argv.slice(2),demo=args.length===1 && args[0]==='--demo';
  const port=47661;
  async function fileSample(){
    const f=await fs.open(args[1],'r');
    try {
      const stat=await f.stat();
      if(!stat.isFile()||stat.size>LIMIT)throw Error();
      const b=Buffer.alloc(LIMIT+1);let used=0;
      while(used<b.length){const {bytesRead}=await f.read(b,used,b.length-used,null);if(!bytesRead)break;used+=bytesRead}
      if(used>LIMIT)throw Error();
      return JSON.parse(b.subarray(0,used).toString());
    } finally {await f.close()}
  }
  try{
    if(!demo && (args.length!==2 || args[0]!=='--snapshot'))throw Error();
    const origin=demo?'http://127.0.0.1:'+port:process.env.NOTCH_MONITOR_PUBLIC_ORIGIN;
    const base=demo?'/notchshare-demo':'/monitor';
    const server=createProvider({sample:demo?demoSnapshot:fileSample,origin,base,demo,secret:demo?'':process.env.NOTCH_MONITOR_READ_TOKEN});
    server.on('error',()=>{console.error('Cannot listen on the local provider port.');process.exitCode=1});
    server.listen(port,'127.0.0.1',()=>console.log(JSON.stringify({schema:'notchshare.connection.v1',transport:'mcp',endpoint:origin+base+'/mcp'})));
  }catch{console.error('Use --demo, or --snapshot FILE with an HTTPS origin and a read-only token (24+ characters) supplied in the environment.');process.exitCode=1}
}
module.exports={createProvider,demoSnapshot};
