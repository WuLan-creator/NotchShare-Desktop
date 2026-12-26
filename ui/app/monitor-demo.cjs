'use strict';
const {createProvider,demoSnapshot}=require('../../examples/monitor-provider/server.cjs');
const origin='http://127.0.0.1:47661',base='/notchshare-demo';
class MonitorDemo {
  constructor(){this.server=null;this.pending=null;this.timeout=null;this.closed=false}
  start(){
    if(this.closed)return Promise.reject(Error('demo_failed'));
    const connection={schema:'notchshare.connection.v1',title:'NotchShare Demo',transport:'mcp',endpoint:origin+base+'/mcp'};
    if(this.pending)return this.pending;
    if(this.server?.listening)return Promise.resolve(connection);
    const server=createProvider({origin,base,demo:true,sample:demoSnapshot});
    this.server=server;
    this.pending=new Promise((resolve,reject)=>{
      server.once('error',e=>{this.server=null;reject(Error(e.code==='EADDRINUSE'?'demo_busy':'demo_failed'))});
      server.listen(47661,'127.0.0.1',()=>{
        if(this.closed){server.close();reject(Error('demo_failed'));return}
        this.timeout=setTimeout(()=>{server.close();server.closeAllConnections();if(this.server===server)this.server=null},600000);
        this.timeout.unref();server.unref();resolve(connection);
      });
    }).finally(()=>{this.pending=null});
    return this.pending;
  }
  close(){
    this.closed=true;clearTimeout(this.timeout);
    if(this.server?.listening){this.server.close();this.server.closeAllConnections()}
    this.server=null;
  }
}
module.exports={MonitorDemo};
