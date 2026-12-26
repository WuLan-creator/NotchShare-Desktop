'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {script,parseSample} = require('../ui/app/ssh-sample.cjs');

const frame = ['NS_SSH_V1','at\t1700000000','cpu1\t100\t5\t10\t200\t20\t1\t2\t3',
  'cpu2\t110\t5\t20\t270\t30\t1\t2\t3','load\t0.25\t1.00\t1.25','uptime\t1234.75',
  'memory\t64\t128','swap\t0\t0','disk\t50\t200\t/data one','process\t73\t205.2\t7\tworker one','end'].join('\n');
const bad = input => assert.throws(()=>parseSample(input),{name:'Error',message:'ssh_output'});
test('converts epoch seconds and KiB, computes one-interval aggregate and retains lifetime multicore process CPU',()=>{
  const got=parseSample(Buffer.from(frame.replaceAll('\n','\r\n')+'\r\n'));
  assert.deepEqual(got,{at:1700000000000,cpu:20,memory:{used:65536,total:131072},swap:{used:0,total:0},
    load:[0.25,1,1.25],uptime:1234.75,disks:[{mount:'/data one',used:51200,total:204800}],
    processes:[{pid:73,cpu:205.2,memory:7168,name:'worker one'}]});
});

test('keeps tick precision above Number.MAX_SAFE_INTEGER, tolerates decreasing iowait only',()=>{
  let s=frame.replace(/cpu1[^\n]+/,'cpu1\t9007199254740993\t0\t0\t2\t1\t0\t0\t0')
    .replace(/cpu2[^\n]+/,'cpu2\t9007199254740994\t0\t0\t5\t0\t0\t0\t0');
  assert.equal(parseSample(s).cpu,25);
  bad(s.replace('9007199254740994','9007199254740992'));
  bad(s.replace(/cpu2[^\n]+/,'cpu2\t9007199254740993\t0\t0\t2\t1\t0\t0\t0'));
});

test('handles diskless views, sanitizes controls, orders busy processes and preserves spaces',()=>{
  const s=frame.replace(/^disk[^\n]+\n/m,'').replace('worker one','worker\u0007\u202e one')
    .replace('\nend','\nprocess\t99\t298.1\t8\ttop worker\nend');
  const got=parseSample(s);
  assert.deepEqual(got.disks,[]);
  assert.deepEqual(got.processes.map(p=>p.pid),[99,73]);
  assert.equal(got.processes[1].name,'worker?? one');
  assert.equal(parseSample(frame.replace('/data one','/data\x1b[31m')).disks[0].mount.includes('\x1b'),false);
});

test('unknown capabilities use one stable code; arbitrary banners, extra rows and stderr never appear in errors',()=>{
  assert.throws(()=>parseSample('NS_SSH_UNSUPPORTED\n'),{message:'ssh_unsupported'});
  for(const v of [null,{},'',Buffer.from([0xff]),'remote diagnostic',frame+'\nremote diagnostic',
    'remote diagnostic\n'+frame,frame.replace('end',''),frame.replace('memory','constructor'),
    frame.replace('load\t','load\tNaN\t'),frame.replace('memory\t64\t128','memory\t999\t1'),
    frame.replace('memory\t64\t128','memory\t0\t0'),frame.replace('1234.75','1e10'),
    frame.replace('1700000000','9007199254740991'),frame.replace('205.2','-1'),
    frame.replace('73\t','0\t'),frame.replace('/data one','relative'),frame.replace('worker one',''),
    frame+'\n'+'X'.repeat(16384)]) bad(v);
  for(const key of ['at','cpu1','cpu2','load','uptime','memory','swap','process']){
    bad(frame.replace(new RegExp('^'+key+'\\t[^\\n]+\\n','m'),''));
  }
});

test('enforces row counts, duplicate checks, numeric bounds and tick widths',()=>{
  const insert = lines=>frame.replace('\nend','\n'+lines.join('\n')+'\nend');
  for(const rows of [['at\t1'],['disk\t0\t1\t/data one'],['process\t73\t0\t1\tother'],
    Array.from({length:16},(_,i)=>'disk\t0\t1\t/d'+i),
    Array.from({length:12},(_,i)=>'process\t'+(i+1)+'\t0\t1\tp')]) bad(insert(rows));
  bad(frame.replace('100\t5','18446744073709551616\t5'));
  bad(frame.replace('205.2\t7','1\t9007199254740991'));
  bad(frame.replace('worker one','x'.repeat(65)));
  bad(frame.replace('/data one','/'+ 'x'.repeat(192)));
});

// Exercise the actual literal payload, including awk and POSIX pipelines. Test-only
// shell functions stand in for Linux utilities and procfs, without touching a host.
function shell() {
  if (process.platform!=='win32') return fs.existsSync('/bin/sh') ? '/bin/sh' : null;
  const git=spawnSync('where.exe',['git.exe'],{encoding:'utf8',windowsHide:true});
  for(const p of (git.stdout||'').trim().split(/\r?\n/)){
    const sh=path.resolve(path.dirname(p),'../usr/bin/sh.exe');
    if(fs.existsSync(sh)) return sh;
  }
  return null;
}
const sh=shell();
const fixture = String.raw`
date() { printf '1700000000\n'; }
sleep() { second_read=1; }
awk() {
  case "$2" in
  /proc/stat)
    if [ "$second_read" = 1 ]; then printf 'cpu 110 5 20 270 30 1 2 3 40 50\n'
    else printf 'cpu 100 5 10 200 20 1 2 3 0 0\n'; fi | command awk "$1";;
  /proc/uptime) printf '1234.75 1000.00\n' | command awk "$1";;
  /proc/loadavg) printf '0.25 1.00 1.25 2/189 123\n' | command awk "$1";;
  *) command awk "$@";;
  esac
}
free() {
  [ "$*" = '-k' ] || return 1
  printf 'Mem: 128 64 8 1 55 44\nSwap: 0 0 0\n'
}
df() {
  [ "$*" = '-lk --output=fstype,size,used,target' ] || return 1
  printf 'Type 1K-blocks Used Mounted on\noverlay 256 50 /\ntmpfs 300 2 /elsewhere\nsquashfs 4 4 /snap/pkg\next4 120 50 /data one\noverlay 120 80 /nested\n'
  i=1; while [ "$i" -lt 40 ]; do printf 'ext4 100 40 /disk%s\n' "$i"; i=$((i+1)); done
}
ps() {
  [ "$*" = '-eo pid=,pcpu=,rss=,comm= --sort=-pcpu,pid' ] || return 1
  printf '   73  205.2  7  worker one\n'
  i=1; while [ "$i" -lt 250 ]; do printf '%s 0.0 0 idle\n' "$i"; i=$((i+1)); done
}
`;
function run(prefix=''){
  const r=spawnSync(sh,['-s'],{input:fixture+'\n'+prefix+'\n'+script,
    encoding:'utf8',windowsHide:true,timeout:6000,maxBuffer:16384});
  if(r.error) throw Error('fixture_shell_failed');
  assert.equal(r.status,0);
  assert.equal(r.stderr,'');
  return r.stdout;
}
test('fixed sh -s script filters pseudo disks, limits lists at source and emits only the requested metrics',
  {skip:!sh&&'POSIX sh unavailable'},()=>{
    const out=run(), sample=parseSample(out);
    assert.ok(Buffer.byteLength(out)<4096);
    assert.equal(sample.cpu,20);
    assert.deepEqual(sample.memory,{used:65536,total:131072});
    assert.equal(sample.processes.length,12);
    assert.equal(sample.disks.length,16);
    assert.equal(sample.processes[0].name,'worker one');
    assert.deepEqual(sample.disks.slice(0,2).map(d=>d.mount),['/','/data one']);
    assert.doesNotMatch(out,/elsewhere|\/snap|nested/);
});
test('failed critical utilities cannot produce partial success or leak diagnostics',
  {skip:!sh&&'POSIX sh unavailable'},()=>{
    for(const cmd of ['date','sleep','free','df','ps']){
      const out=run(cmd+'() { printf "private diagnostic\\n" >&2; return 1; }');
      assert.equal(out.trim(),'NS_SSH_UNSUPPORTED');
      assert.throws(()=>parseSample(out),{message:'ssh_unsupported'});
    }
});
