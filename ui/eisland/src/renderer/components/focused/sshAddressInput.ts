/* eIsland · GPL-3.0-or-later. */
export interface SshAddressInput {host:string;user?:string;port?:string}
export const validSshUser=(user:string)=>/^\w[\w.-]{0,63}$/.test(user);
export const validSshPort=(port:string)=>/^\d{1,5}$/.test(port)&&Number(port)>=1&&Number(port)<=65535;
export function validSshHost(host:string):boolean {
  if(host.includes(':')){
    const literal=host.startsWith('[')&&host.endsWith(']')?host.slice(1,-1):host;
    if(!/^[0-9a-f:.]+$/i.test(literal)||literal.length>45)return false;
    try{new URL('http://['+literal+']/');return true;}catch{return false;}
  }
  return host.length<=253&&host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

/** Parse a destination only. No command execution, config lookup or clipboard access. */
export function parseSshAddressInput(raw:string):SshAddressInput|null {
  if(raw.length>512||/[\r\n\x00-\x08\x0b-\x1f\x7f]/.test(raw))return null;
  let dest=raw.trim(),port:string|undefined;
  if(validSshHost(dest))return {host:dest};
  const command=/^ssh[ \t]/.test(dest);
  if(command){
    const args=dest.split(/[ \t]+/).slice(1);
    if(args.length===1)dest=args[0];
    else if(args.length===3&&args[0]==='-p'){port=args[1];dest=args[2];}
    else if(args.length===3&&args[1]==='-p'){port=args[2];dest=args[0];}
    else return null;
  }else if(/^ssh:\/\//i.test(dest))dest=dest.slice(6);
  // Brackets disambiguate a literal IPv6 address and an optional port.
  const parts=/^(?:([^@]+)@)?(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d+))?$/i.exec(dest);
  if(!parts||(parts[1]!==undefined&&!validSshUser(parts[1]))||!validSshHost(parts[2])||(command&&(!parts[1]||parts[3])))return null;
  port=port??parts[3];
  if(port!==undefined&&!validSshPort(port))return null;
  return {host:parts[2],...(parts[1]!==undefined?{user:parts[1]}:{}),...(port!==undefined?{port:String(Number(port))}:{})};
}
