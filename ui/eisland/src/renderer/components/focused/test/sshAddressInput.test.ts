/* eIsland · GPL-3.0-or-later. */
import {expect,it} from 'vitest';
import {parseSshAddressInput} from '../sshAddressInput';

it.each([
  ['server.example',{host:'server.example'}],
  ['[2001:db8::1]',{host:'[2001:db8::1]'}],
  ['2001:db8::1',{host:'2001:db8::1'}],
  ['ssh://server.example:2222',{host:'server.example',port:'2222'}],
  ['server.example:2222',{host:'server.example',port:'2222'}],
  ['ssh://[2001:db8::1]:2200',{host:'[2001:db8::1]',port:'2200'}],
  ['[2001:db8::1]:2200',{host:'[2001:db8::1]',port:'2200'}],
  ['viewer@server.example',{host:'server.example',user:'viewer'}],
  ['viewer@server.example:2222',{host:'server.example',user:'viewer',port:'2222'}],
  ['ssh://viewer@[2001:db8::1]:2222',{host:'[2001:db8::1]',user:'viewer',port:'2222'}],
  ['viewer@[::1]',{host:'[::1]',user:'viewer'}],
  ['ssh -p 2222 viewer@server.example',{host:'server.example',user:'viewer',port:'2222'}],
  ['ssh viewer@[::1] -p 2222',{host:'[::1]',user:'viewer',port:'2222'}],
] as const)('parses only destination fields from %s',(raw,expected)=>expect(parseSshAddressInput(raw)).toEqual(expected));

it.each(['','-V','ssh -o BatchMode=yes viewer@host','ssh viewer@host -i file','ssh viewer@host extra',
  'ssh -p 22 viewer@host -p 23','ssh -p 22 viewer@host:22','ssh -p 0 viewer@host','viewer@host:65536','host:65536','ssh://host:-1','ssh://:2222','example.org:22:23',
  'ssh://user:password@host','ssh://user@host/file','ssh://user@host?query','ssh://user@host#fragment',
  'viewer@[::zz]','viewer@[1:2:3]','viewer@host;echo','ssh viewer@host\nnext','viewer@host\r\n','-p@host',
  'ssh -p 22 viewer@host | command','ssh viewer@host && next','ssh://user@host%2fname',
])('rejects unsupported input %j',raw=>expect(parseSshAddressInput(raw)).toBeNull());
