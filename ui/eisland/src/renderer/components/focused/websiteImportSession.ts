/* eIsland · GPL-3.0-or-later. */
import type {CandidateSDK,WebsitePreview} from '@notchshare/../sdk/candidate';
export type {WebsiteFeed} from '@notchshare/../sdk/candidate';
export type WebsiteImportApi=Partial<Pick<CandidateSDK,'websiteChoose'|'websiteConnect'|'websiteRemove'>> & {
  inputFocus?:(active:boolean)=>Promise<unknown>;
};
const focusStates=new WeakMap<WebsiteImportApi,{input:boolean;importing:boolean}>();
export function websiteInputFocus(api:WebsiteImportApi,owner:'input'|'importing',active:boolean){
  const state=focusStates.get(api)??{input:false,importing:false};
  const held=state.input||state.importing;
  state[owner]=active;focusStates.set(api,state);
  if(held!==(state.input||state.importing))void api.inputFocus?.(!held).catch(()=>{});
}

export function publicError(error:unknown){
  const message=(error instanceof Error?error.message:typeof error==='string'?error:'')
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'').trim();
  // Only short, already-sanitized Chinese UI errors from main may be shown.
  return message.length<=180&&/[\u3400-\u9fff]/u.test(message)&&
    !/[\x00-\x1f\x7f<>/\\@=]|[A-Za-z0-9_-]{24,}/.test(message)?message:'';
}
function preview(raw:unknown):WebsitePreview {
  if(!raw||typeof raw!=='object')throw Error('');
  const {id,name,endpoint,manual}=raw as WebsitePreview;
  if(typeof id!=='string'||!id||typeof name!=='string'||!name||typeof endpoint!=='string'||typeof manual!=='boolean')throw Error('');
  const url=new URL(endpoint);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||!endpoint.endsWith('/')||/[\s\\]/.test(endpoint))throw Error('');
  return {id,name,endpoint,manual}; // Never retain file contents, path, grant or token.
}
type State={preview:WebsitePreview|null;manual:boolean;busy:''|'choose'|'connect'|'remove';feedback:''|'unavailable'|'chooseFailed'|'connectFailed'|'removeFailed'|'connected'|'removed';message:string};
const blank=():State=>({preview:null,manual:false,busy:'',feedback:'',message:''});
export class WebsiteImportSession {
  private state=blank();
  private listeners=new Set<()=>void>();
  constructor(private api:WebsiteImportApi){}
  snapshot=()=>this.state;
  subscribe=(cb:()=>void)=>{this.listeners.add(cb);this.hold();return ()=>{this.listeners.delete(cb);this.hold();};};
  private hold(){websiteInputFocus(this.api,'importing',(!!this.listeners.size&&!!this.state.preview)||['choose','connect'].includes(this.state.busy));}
  private update(patch:Partial<State>){this.state={...this.state,...patch};this.hold();for(const f of this.listeners)f();}
  async choose(){
    if(this.state.busy||this.state.preview)return;
    if(!this.api.websiteChoose||!this.api.websiteConnect){this.update({feedback:'unavailable',message:''});return;}
    this.update({busy:'choose',feedback:'',message:''});
    try{const result=await this.api.websiteChoose();this.update({preview:result===null?null:preview(result),manual:false});}
    catch(e){this.update({feedback:'chooseFailed',message:publicError(e)});}
    finally{this.update({busy:''});}
  }
  consent(id:string,value:boolean){
    if(!this.state.busy&&this.state.preview?.id===id&&this.state.preview.manual)this.update({manual:value===true});
  }
  cancel(id:string){if(!this.state.busy&&this.state.preview?.id===id)this.update(blank());}
  async connect(id:string){
    const p=this.state.preview;
    if(!p||p.id!==id||this.state.busy||!this.api.websiteConnect)return;
    const allowed=p.manual&&this.state.manual;
    this.update({busy:'connect',feedback:'',message:''});
    try{if(await this.api.websiteConnect(p.id,allowed)!==true)throw Error('');this.update({...blank(),feedback:'connected'});}
    catch(e){this.update({busy:'',feedback:'connectFailed',message:publicError(e)});}
  }
  async remove(id:string){
    if(this.state.busy||this.state.preview||!id.startsWith('feed-'))return;
    if(!this.api.websiteRemove){this.update({feedback:'unavailable',message:''});return;}
    this.update({busy:'remove',feedback:'',message:''});
    try{if(await this.api.websiteRemove(id)!==true)throw Error('');this.update({...blank(),feedback:'removed'});}
    catch(e){this.update({busy:'',feedback:'removeFailed',message:publicError(e)});}
  }
}
const sessions=new WeakMap<WebsiteImportApi,WebsiteImportSession>();
const unavailable:WebsiteImportApi={};
export function importSessionFor(api:WebsiteImportApi=unavailable){
  let session=sessions.get(api);
  if(!session){session=new WebsiteImportSession(api);sessions.set(api,session);}
  return session;
}
