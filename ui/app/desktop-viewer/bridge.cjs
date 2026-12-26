'use strict';
const http = require('node:http');
const net = require('node:net');
const {randomBytes,timingSafeEqual} = require('node:crypto');
const {WebSocketServer,createWebSocketStream} = require('ws');
const fs = require('node:fs');
const path = require('node:path');
const HOST = '127.0.0.1';
const assets = new Map([['/', ['index.html','text/html; charset=utf-8']],
  ['/viewer.js',['viewer.js','text/javascript; charset=utf-8']], ['/viewer.css',['viewer.css','text/css; charset=utf-8']]]);
function assetsAvailable(){return [...assets.values()].every(([name])=>fs.statSync(path.join(__dirname,name),{throwIfNoEntry:false})?.isFile());}
function makeBridge(port,localTicket,onEnd){
  if(!Number.isInteger(port)||port<1||port>65535||!Buffer.isBuffer(localTicket)||localTicket.length!==32)throw Error('remote_engine_failed');
  const files=new Map([...assets].map(([url,[name,type]])=>[url,{type,body:fs.readFileSync(path.join(__dirname,name))}]));
  let key=randomBytes(32).toString('hex'),authority,used=false,closed=false,tcp,stream,client,deadline;
  const sockets=new Set(),ws=new WebSocketServer({noServer:true,maxPayload:1024*1024,perMessageDeflate:false,
    handleProtocols:()=> 'binary'});
  const server=http.createServer({maxHeaderSize:8192,headersTimeout:6000,requestTimeout:8000},(req,res)=>{
    const file=req.headers.host===authority && req.method==='GET' && files.get(req.url);
    if(!file||closed){res.writeHead(404,{'Connection':'close'}).end();return;}
    const csp="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src ws://"+authority+"/stream; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";
    res.writeHead(200,{'Content-Type':file.type,'Content-Length':file.body.length,'Content-Security-Policy':csp,
      'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'no-store',
      'Cross-Origin-Resource-Policy':'same-origin','X-Frame-Options':'DENY'}).end(file.body);
  });
  server.maxConnections=16;
  server.on('connection',s=>{sockets.add(s);s.once('close',()=>sockets.delete(s));});
  server.on('clientError',(_,s)=>s.destroy());
  server.on('upgrade',(req,socket,head)=>{
    const protocols=String(req.headers['sec-websocket-protocol']||'').split(',').map(s=>s.trim());
    const proof=Buffer.from(protocols[1]||''),expected=Buffer.from('session.'+key);
    if(closed||used||req.url!=='/stream'||req.method!=='GET'||req.headers.host!==authority||
      req.headers.origin!=='http://'+authority||protocols.length!==2||protocols[0]!=='binary'||
      proof.length!==expected.length||!timingSafeEqual(proof,expected)){
      socket.destroy();return;
    }
    ws.handleUpgrade(req,socket,head,peer=>{
      used=true;key='';client=peer;clearTimeout(deadline);
      const end=reason=>{if(!closed)onEnd(reason);};
      peer.once('error',()=>end('remote_engine_failed'));
      peer.once('close',code=>end(code===1000?'':'remote_engine_failed'));
      tcp=net.createConnection({host:HOST,family:4,port});
      tcp.setNoDelay(true);
      deadline=setTimeout(()=>end('remote_engine_failed'),10000);
      tcp.once('error',()=>end('remote_engine_failed'));
      tcp.once('close',()=>end(''));
      stream=createWebSocketStream(peer,{highWaterMark:65536});
      stream.once('error',()=>end('remote_engine_failed'));
      tcp.once('connect',()=>{
        if(closed)return;
        tcp.write(localTicket,err=>{
          localTicket.fill(0);
          if(closed)return;
          if(err){end('remote_engine_failed');return;}
          clearTimeout(deadline);
          tcp.pipe(stream).pipe(tcp);
        });
      });
    });
  });
  const listening=new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen({host:HOST,port:0,exclusive:true},()=>{
      server.removeListener('error',reject);
      server.on('error',()=>{if(!closed)onEnd('remote_engine_failed');});
      authority=HOST+':'+server.address().port;
      if(!closed)deadline=setTimeout(()=>onEnd('remote_engine_failed'),20000);
      resolve();
    });
  });
  let closing;
  return {
    async bootstrap(){await listening;if(closed)throw Error('remote_engine_failed');return 'http://'+authority+'/#'+key;},
    close(){
      if(closing)return closing;
      closed=true;key='';clearTimeout(deadline);
      for(const sock of sockets)sock.destroy();
      tcp?.destroy();localTicket.fill(0);client?.terminate();stream?.destroy();ws.close();
      closing=listening.catch(()=>{}).then(()=>new Promise(resolve=>{
        if(!server.listening){resolve();return;}
        server.close(resolve);for(const sock of sockets)sock.destroy();
      }));
      return closing;
    }
  };
}
module.exports={assetsAvailable,makeBridge};
