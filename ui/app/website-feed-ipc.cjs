'use strict';
const path=require('node:path');
const safeId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id);
const preview=({id,name,endpoint,manual})=>({id,name,endpoint,manual:manual===true});
// Only known public messages may cross IPC. A transport/library Error can contain
// local paths, response bodies or a bearer token, even when it has a useful code.
const messages=new Set([
 '网站连接或展示模板格式无效。','系统凭据库不可用，或凭据与网站连接不匹配。','无法读取或保存网站连接设置。',
 '网站响应格式无效。','网站连接已移除或不可用。','网站接口须为以 / 结尾且不含凭据、查询或片段的 HTTPS 地址。',
 '无法读取所选 JSON 文件，或文件超过 64 KiB。','网站接口发生重定向，已停止请求。','网站请求超时。','无法建立安全的网站连接。',
 '连接预览已失效，请重新选择文件。','连接文件未授权人工验证。','此网站接口已添加或正在连接。','最多可添加 8 个网站接口。',
]);
function publicMessage(value,fallback){
 if(value==='网站接口须为以 / 结尾且不含凭据、查询或片段的 HTTPS 地址。')return '网站接口须为以斜杠结尾且不含凭据、查询或片段的 HTTPS 地址。';
 return messages.has(value)||typeof value==='string'&&/^网站拒绝请求（HTTP [1-5]\d\d）。$/.test(value)?value:fallback;
}
// Each public method returns only renderer fields. Paths, grants and tokens stay in main.
function websiteFeedIpc({feeds,choose,hold,changed}){
 let picking=false,closed=false;
 const ensure=()=>{if(closed)throw Error('网站连接已关闭。');};
 return {
  async choose(){
   ensure();if(picking)throw Error('请选择当前窗口中的文件。');
   picking=true;hold(true);
   try{
    const result=await choose();ensure();if(result.canceled)return null;
    if(!Array.isArray(result.filePaths)||result.filePaths.length<1||result.filePaths.length>2||!result.filePaths.every(p=>typeof p==='string'&&path.isAbsolute(p)&&path.extname(p).toLowerCase()==='.json'))throw Error();
    const data=await feeds.choose(result.filePaths);ensure();return preview(data);
   }catch(e){throw Error(publicMessage(e?.message,'无法导入网站 JSON 文件，请检查连接文件和模板。'));}
   finally{picking=false;if(!closed)hold(false);}
  },
  async connect(id,manual){
   ensure();if(!safeId(id)||typeof manual!=='boolean')throw Error('网站预览或授权选项无效。');
   try{await feeds.connect(id,manual);ensure();changed();return true;}
   catch(e){throw Error(publicMessage(e?.message,'网站连接失败，请检查地址、网络及授权是否已过期。'));}
  },
  async remove(id){
   ensure();if(!safeId(id)||!id.startsWith('feed-'))throw Error('网站连接标识无效。');
   try{await feeds.remove(id);ensure();changed();return true;}catch(e){throw Error(publicMessage(e?.message,'无法移除网站连接。'));}
  },
  view(){return feeds.view().filter(r=>safeId(r.id)&&r.id.startsWith('feed-')).map(r=>({...preview(r),manualOnline:r.manualOnline===true,error:r.error?publicMessage(r.error,'网站连接暂不可用。'):''}));},
  close(){if(closed)return;closed=true;if(picking)hold(false);},
 };
}
module.exports={websiteFeedIpc};
