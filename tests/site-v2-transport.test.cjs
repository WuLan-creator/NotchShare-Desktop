'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const {exchange} = require('../ui/app/site-v2-transport.cjs');

async function loopback(t,handler) {
  const server = http.createServer(handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return 'http://127.0.0.1:'+server.address().port+'/notchshare/v2/';
}

test('uses a same-origin fixed route with scoped credentials and conditional reads',async t=>{
  const received = [];
  const url = await loopback(t,(req,res)=>{
    received.push([req.url,req.headers.authorization,req.headers['if-none-match']]);
    res.setHeader('ETag','"sample"');
    if(req.headers['if-none-match']==='"sample"'){res.writeHead(304).end();return;}
    res.writeHead(200,{'Content-Type':'application/json'}).end('{"ok":true}');
  });
  const opts = {localDemo:true,token:'sample_token'};
  const initial = await exchange(url,'snapshot',opts);
  assert.equal(initial.tag,'"sample"');
  assert.equal((await exchange(url,'snapshot',{...opts,tag:initial.tag})).status,304);
  assert.deepEqual(received,[
    ['/notchshare/v2/snapshot','Bearer sample_token',undefined],
    ['/notchshare/v2/snapshot','Bearer sample_token','"sample"']
  ]);
});

test('rejects redirects, invalid response types and missing 304 cache context',async t=>{
  let hits = 0;
  const url = await loopback(t,(_req,res)=>{
    hits++;
    if(hits===1)res.writeHead(302,{Location:'/never-requested'}).end();
    else if(hits===2)res.writeHead(200,{'Content-Type':'text/html'}).end('<p>not a snapshot</p>');
    else res.writeHead(304).end();
  });
  await assert.rejects(exchange(url,'snapshot',{localDemo:true}),/redirect/);
  assert.equal(hits,1);
  await assert.rejects(exchange(url,'snapshot',{localDemo:true}),/invalid_response/);
  await assert.rejects(exchange(url,'snapshot',{localDemo:true}),/redirect/);
  assert.equal(hits,3);
});
