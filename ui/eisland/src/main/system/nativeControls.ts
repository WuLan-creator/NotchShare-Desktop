/* GPL-3.0-or-later. Copyright (C) 2026-present JNTMTMTM and pyisland.com.
 * Original author: JNTMTMTM https://github.com/JNTMTMTM
 * NotchShare modification: guard Windows-only helpers during UOS startup.
 */
type Brightness=typeof import('@eisland/windows-brightness-helper');
type Volume=typeof import('@eisland/windows-volume-helper');
type Icons=typeof import('@eisland/windows-application-icon-helper');
function windowsOnly<T>(name:string):T|null{
 if(process.platform!=='win32')return null;
 try{return require(name) as T;}catch{console.warn('[Native] Optional capability unavailable:',name);return null;}
}
const brightness=windowsOnly<Brightness>('@eisland/windows-brightness-helper');
const volume=windowsOnly<Volume>('@eisland/windows-volume-helper');
const icons=windowsOnly<Icons>('@eisland/windows-application-icon-helper');
export const getBrightnessAsync:Brightness['getBrightnessAsync']=async()=>brightness?brightness.getBrightnessAsync():null;
export const setBrightnessAsync:Brightness['setBrightnessAsync']=async value=>brightness?brightness.setBrightnessAsync(value):false;
export const getVolumeAsync:Volume['getVolumeAsync']=async()=>volume?volume.getVolumeAsync():null;
export const setVolumeAsync:Volume['setVolumeAsync']=async value=>volume?volume.setVolumeAsync(value):false;
export const getMuteAsync:Volume['getMuteAsync']=async()=>volume?volume.getMuteAsync():null;
export const setMuteAsync:Volume['setMuteAsync']=async value=>volume?volume.setMuteAsync(value):false;
export const getIconByPath:Icons['getIconByPath']=value=>icons?icons.getIconByPath(value):null;
export const getIconByShortcutPath:Icons['getIconByShortcutPath']=value=>icons?icons.getIconByShortcutPath(value):null;
