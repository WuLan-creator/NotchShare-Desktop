// All three desktop clients can negotiate a desktop-v1 session. A target
// still needs an enabled, authorized host. Old peers may omit their platform.
export function remoteTargetSupported(local?:string,remote?:string) {
  const compatible=(os?:string)=>!os||['darwin','linux','win32'].includes(os);
  return compatible(local)&&compatible(remote);
}
