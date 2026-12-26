'use strict';
// Electron 45 uses asynchronous ClipboardItem/Blob operations. This adapter
// preserves raw-format names for exclusion markers and never logs contents.
class ClipboardPort{
  constructor({clipboard,ClipboardItem,nativeImage}){Object.assign(this,{clipboard,ClipboardItem,nativeImage});this.items=[];this.formats=new Map();}
  async availableFormats(){
    this.items=await this.clipboard.read();this.formats.clear();
    for(const item of this.items)for(const type of item.types){
      const raw=/^electron application\/osclipboard;format="(.+)"$/.exec(type);
      this.formats.set(raw?raw[1]:type,{item,type});
    }
    return Array.from(this.formats.keys());
  }
  async readBuffer(format){const match=this.formats.get(format);if(!match)return Buffer.alloc(0);const blob=await match.item.getType(match.type);return Buffer.from(await blob.arrayBuffer());}
  async readText(){const match=this.formats.get('text/plain');if(!match)return '';return (await match.item.getType(match.type)).text();}
  async readImage(){return this.nativeImage.createFromBuffer(await this.readBuffer('image/png'));}
  async writeText(value){await this.clipboard.writeText(value);}
  async writeImage(image){await this.clipboard.write([new this.ClipboardItem({'image/png':new Blob([image.toPNG()],{type:'image/png'})})]);}
  release(){this.items=[];this.formats.clear();}
}
module.exports={ClipboardPort};
