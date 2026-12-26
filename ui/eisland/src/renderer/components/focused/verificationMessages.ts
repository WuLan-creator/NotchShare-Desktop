/* eIsland / https://github.com/JNTMTMTM/eIsland
 * Copyright (C) 2026 NotchShare contributors. GPL-3.0-or-later.
 */
/** @file verificationMessages.ts
 * @description Project private recognition records into the original chat, without changing chat storage.
 * @author 鸡哥
 */
import type { VerificationHistory } from '@notchshare/../sdk/candidate';
import type { AiChatMessage } from '../../store/types';

export const VERIFICATION_SESSION_ID = 'notch-verification';

/** Keep the last manually selected chat first; automatic activity never participates in sorting. */
export function manualSessionsFirst<T extends {id:string}>(sessions:T[], active:string):T[] {
  return [...sessions.filter(s=>s.id===active), ...sessions.filter(s=>s.id!==active)];
}

/** Plain message text plus a validated local image; no model reasoning or provider error body. */
export function verificationMessages(history:VerificationHistory, label:(key:string)=>string):AiChatMessage[] {
  const messages:AiChatMessage[]=[];
  for(const entry of history.entries){
    if(!['image/png','image/jpeg'].includes(entry.image_mime)||entry.image_base64.length>349528||!/^[A-Za-z0-9+/]+={0,2}$/.test(entry.image_base64))continue;
    messages.push({role:'user',content:`${entry.job} · ${entry.attempt} · ${new Date(entry.sentAt).toLocaleString()}\n${label('sent')}`,
      verificationImage:{mime:entry.image_mime as 'image/png'|'image/jpeg',base64:entry.image_base64,prompt:entry.prompt}});
    for(const event of entry.events){
      const text=event.kind==='reply' ? event.text||label('emptyReply') : `${new Date(event.at).toLocaleTimeString()} · ${label('events.'+event.kind)}${event.kind==='error'?' · '+label('errors.'+event.text):''}`;
      messages.push({role:'assistant',content:text+(event.truncated?'\n'+label('truncated'):''),verificationEvent:event.kind,finalized:true});
    }
  }
  return messages;
}
