'use strict';
// RFB 3.8 ends at the already authenticated, one-use desktop IPC channel.
// No listener, credential interface, clipboard, file, resize or shell messages.
const crypto=require('node:crypto');
const protocol=Buffer.from('RFB 003.008\n');
const pixelFormat=Buffer.from([32,24,0,1,0,255,0,255,0,255,0,8,16,0,0,0]);
const cursorEncoding=-239,activeDelay=85;
const special=new Map([
  [0xff08,14],[0xff09,15],[0xff0d,28],[0xff1b,1],[0xff50,0x147],[0xff51,0x14b],[0xff52,0x148],
  [0xff53,0x14d],[0xff54,0x150],[0xff55,0x149],[0xff56,0x151],[0xff57,0x14f],
  [0xff63,0x152],[0xffff,0x153],[0xffe1,42],[0xffe2,54],[0xffe3,29],[0xffe4,0x11d],
  [0xffe5,58],[0xffe7,0x15b],[0xffe8,0x15c],[0xffe9,56],[0xffea,0x138],[0xffeb,0x15b],
  [0xffec,0x15c],[0xff8d,0x11c],[0xff7f,0x145],[0x20,57]
]);
for(let i=0;i<12;i++)special.set(0xffbe+i,i<10?59+i:87+i-10);
for(const [start,plain,shift] of [
  [2,'1234567890-=','!@#$%^&*()_+'],[16,'qwertyuiop[]','QWERTYUIOP{}'],
  [30,"asdfghjkl;'","ASDFGHJKL:\""],[41,'\x60','~'],[43,'\\','|'],[44,'zxcvbnm,./','ZXCVBNM<>?']
])for(let i=0;i<plain.length;i++)for(const chars of [plain,shift])special.set(chars.charCodeAt(i),start+i);

function viewport({width,height}){
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<2||height<2)throw Error('remote_host_unavailable');
  const scale=Math.min(1,1440/width,900/height);
  return {width:Math.max(2,Math.round(width*scale)),height:Math.max(2,Math.round(height*scale))};
}
function serverInfo(width,height){
  const name=Buffer.from('NotchShare');
  const info=Buffer.alloc(24+name.length);
  info.writeUInt16BE(width);info.writeUInt16BE(height,2);pixelFormat.copy(info,4);
  info.writeUInt32BE(name.length,20);name.copy(info,24);return info;
}
function rectangle(w,h,encoding){
  const info=Buffer.alloc(12);info.writeUInt16BE(w,4);info.writeUInt16BE(h,6);
  info.writeInt32BE(encoding,8);return info;
}
// RFC 6143 Cursor. NoVNC otherwise hides the system pointer until the first
// cursor shape arrives. The viewer moves this shape locally, independent of
// network latency, frame rate, viewport scale and the host's screen DPI.
function pointerShape(){
  const rows=[
    '#','##','#.#','#..#','#...#','#....#','#.....#','#......#',
    '#.......#','#........#','#.........#','#..........#',
    '#......######','#...#..#','#..##...#','#.#  #..#','##   #...#',
    '#     #..#','      #..#','       ##'
  ];
  const width=16,height=rows.length,pixels=Buffer.alloc(width*height*4),mask=Buffer.alloc(height*2);
  for(let y=0;y<height;y++){
    const row=rows[y];
    for(let x=0;x<row.length;x++){
      if(row[x]===' ')continue;
      const i=(y*width+x)*4;
      if(row[x]==='.')pixels.fill(255,i,i+3);
      mask[y*2+(x>>3)]|=128>>(x&7);
    }
  }
  return Buffer.concat([rectangle(width,height,cursorEncoding),pixels,mask]);
}
function lengthBytes(size){
  if(!Number.isInteger(size)||size<=0||size>0x3fffff)throw Error('remote_engine_failed');
  return Buffer.from(size<128?[size]:size<16384?[(size&127)|128,size>>7]:
    [(size&127)|128,((size>>7)&127)|128,size>>14]);
}
function sizeOf(data){
  switch(data[0]){
    case 0:return 20;
    case 2:{
      if(data.length<4)return 4;
      const count=data.readUInt16BE(2);if(count>256)throw Error('remote_engine_failed');
      return 4+count*4;
    }
    case 3:return 10;
    case 4:return 8;
    case 5:return 6;
    case 6:{
      if(data.length<8)return 8;
      const size=data.readUInt32BE(4);if(size>65536)throw Error('remote_engine_failed');
      return 8+size;
    }
    case 255:return 12;
    default:throw Error('remote_engine_failed');
  }
}

class DesktopSession {
  constructor({socket,width,height,capture,apply,end,localPointer=true}){
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<2||height<2||width>1440||height>900)throw Error('remote_engine_failed');
    Object.assign(this,{socket,width,height,capture,apply,end});
    // A viewer cursor requires a source that can omit the host pointer.
    this.localPointer=localPointer===true;this.clientCursor=false;
    this.buffer=Buffer.alloc(0);this.phase=0;this.mask=0;this.keys=new Set();
    this.inputCount=0;this.start=Date.now();this.last=0;this.delay=activeDelay;this.activeUntil=0;this.stopped=false;
    this.received=data=>{try{this.feed(data);}catch{this.stop('remote_engine_failed');}};
    this.error=()=>this.stop('remote_engine_failed');this.closed=()=>this.stop('');
    socket.setTimeout?.(10000,this.error);
    socket.on('data',this.received);socket.once('error',this.error);
    socket.once('close',this.closed);socket.once('end',this.closed);
    this.timeout=setTimeout(this.error,15000);this.timeout.unref?.();
    socket.write(protocol);socket.resume();
  }
  stop(reason=''){
    if(this.stopped)return;
    this.stopped=true;clearTimeout(this.timeout);clearTimeout(this.next);clearTimeout(this.frameDeadline);
    this.buffer=Buffer.alloc(0);this.keys.clear();this.signature=null;
    this.socket.removeListener('data',this.received);this.socket.destroy();this.end(reason);
  }
  feed(bytes){
    if(this.stopped)return;
    if(this.buffer.length+bytes.length>256*1024)throw Error('remote_engine_failed');
    this.buffer=this.buffer.length?Buffer.concat([this.buffer,bytes]):bytes;
    let processed=0;
    while(this.buffer.length&&!this.stopped){
      if(++processed>8192)throw Error('remote_engine_failed');
      const size=this.phase===0?12:this.phase<3?1:sizeOf(this.buffer);
      if(this.buffer.length<size)return;
      const message=this.buffer.subarray(0,size);this.buffer=this.buffer.subarray(size);
      if(this.phase===0){
        if(!message.equals(protocol))throw Error('remote_engine_failed');
        this.socket.write(Buffer.from([1,1]));this.phase=1;
      }else if(this.phase===1){
        if(message[0]!==1)throw Error('remote_engine_failed');
        this.socket.write(Buffer.alloc(4));this.phase=2;
      }else if(this.phase===2){
        if(message[0]>1)throw Error('remote_engine_failed');
        this.socket.write(serverInfo(this.width,this.height));this.phase=3;
      }else this.message(message);
    }
  }
  message(b){
    const type=b[0];
    if(type===0){
      const fmt=b.subarray(4,20);
      if(!fmt.subarray(0,10).equals(pixelFormat.subarray(0,10))||
         !['000810','100800'].includes(fmt.subarray(10,13).toString('hex')))throw Error('remote_engine_failed');
      this.bgr=fmt[10]===16;
    }else if(type===2){
      const enc=new Set();for(let i=4;i<b.length;i+=4)enc.add(b.readInt32BE(i));
      this.jpeg=enc.has(7)&&[...enc].some(n=>n>=-32&&n<=-23);
      this.extended=enc.has(-258);
      this.clientCursor=this.localPointer&&enc.has(cursorEncoding);
      if(!this.clientCursor)this.sentCursor=false;
    }else if(type===3){
      if(!b.readUInt16BE(6)||!b.readUInt16BE(8))throw Error('remote_engine_failed');
      clearTimeout(this.timeout);
      this.lastRequest=Date.now();
      this.request=true;this.force||=b[1]===0;
      this.schedule();
    }else if(type===4||type===255||type===5){
      if(!this.rendered)return;
      const now=Date.now();
      if(now-this.start>1000){this.start=now;this.inputCount=0;}
      if(++this.inputCount>4096)throw Error('remote_engine_failed');
      const events=type===5?this.pointer(b):this.key(b);
      if(events.length){
        this.apply(events);
        // Wake the pending update after idle, but never start a second
        // capture or send a frame without a client request.
        this.activeUntil=now+300;
        if(this.delay>activeDelay){
          this.delay=activeDelay;clearTimeout(this.next);this.next=null;this.schedule();
        }
      }
    }
    // ClientCutText (6) is bounded and discarded without reading its content.
  }
  key(b){
    const extended=b[0]===255;
    if(extended&&(b[1]!==0||!this.sentExtension))throw Error('remote_engine_failed');
    const down=extended?b.readUInt16BE(2):b[1];
    if(down>1)throw Error('remote_engine_failed');
    const physical=extended?b.readUInt32BE(8):0;
    const code=physical>0&&physical<256?(physical&127)+((physical&128)?256:0):special.get(b.readUInt32BE(4));
    if(!code||code>0x17f||!(code&127))return [];
    if(down)this.keys.add(code);else if(!this.keys.delete(code))return [];
    return [{type:'key',code,down:!!down,...(code>=71&&code<=83?{numlock:true}:{})}];
  }
  pointer(b){
    const mask=b[1],x=Math.min(this.width-1,b.readUInt16BE(2)),y=Math.min(this.height-1,b.readUInt16BE(4));
    const events=[{type:'move',x:Math.round(65535*x/(this.width-1)),y:Math.round(65535*y/(this.height-1))}];
    for(const [bit,code] of [[1,1],[2,3],[4,2]]){
      if((mask^this.mask)&bit)events.push({type:'button',code,down:!!(mask&bit)});
    }
    for(const [bit,axis,value] of [[8,'vertical',1],[16,'vertical',-1],[32,'horizontal',-1],[64,'horizontal',1]]){
      if((mask&bit)&&!(this.mask&bit))events.push({type:'wheel',axis,value});
    }
    this.mask=mask;return events;
  }
  schedule(){
    if(this.stopped||this.next||this.working||!this.request)return;
    this.next=setTimeout(()=>{
      this.next=null;void this.frame().catch(()=>this.stop('remote_engine_failed'));
    },Math.max(0,this.last+this.delay-Date.now()));
    this.next.unref?.();
  }
  async frame(){
    if(this.stopped)return;
    this.working=true;this.request=false;
    const jpeg=!!this.jpeg,swap=!!this.bgr,force=this.force;this.force=false;this.last=Date.now();
    this.frameDeadline=setTimeout(this.error,8000);this.frameDeadline.unref?.();
    const clientCursor=!!this.clientCursor;
    const pixels=await this.capture(jpeg,clientCursor);
    if(this.stopped)return;
    if(!Buffer.isBuffer(pixels)||(jpeg?(pixels.length<4||pixels[0]!==255||pixels[1]!==216||pixels.length>0x3fffff):
      pixels.length!==this.width*this.height*4))throw Error('remote_engine_failed');
    const fingerprint=crypto.createHash('sha256').update(pixels).digest('hex');
    const unchanged=!force&&fingerprint===this.signature;
    this.signature=fingerprint;
    this.delay=unchanged&&Date.now()>=this.activeUntil?Math.min(425,this.delay+65):activeDelay;
    const extensions=[];
    if(this.extended&&!this.sentExtension){
      extensions.push(rectangle(0,0,-258));this.sentExtension=true;
    }
    if(clientCursor&&this.clientCursor&&!this.sentCursor){
      extensions.push(pointerShape());this.sentCursor=true;
    }
    const chunks=[Buffer.from([0,0,0,extensions.length+(unchanged?0:1)]),...extensions];
    if(!unchanged){
      if(!jpeg&&swap)for(let i=0;i<pixels.length;i+=4){const r=pixels[i];pixels[i]=pixels[i+2];pixels[i+2]=r;}
      chunks.push(rectangle(this.width,this.height,jpeg?7:0));
      if(jpeg)chunks.push(Buffer.from([0x90]),lengthBytes(pixels.length));
      chunks.push(pixels);
    }
    if(!this.socket.write(Buffer.concat(chunks)))await new Promise(resolve=>{
      const done=()=>{this.socket.off('drain',done);this.socket.off('close',done);resolve();};
      this.socket.once('drain',done);this.socket.once('close',done);
    });
    clearTimeout(this.frameDeadline);this.rendered=true;this.working=false;this.schedule();
  }
}
module.exports={DesktopSession,viewport,lengthBytes,serverInfo};
