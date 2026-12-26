'use strict';

// A fixed stdin payload for "sh -s". No remote files, arguments, environment
// dumps or command lines are collected. An unsupported host returns one marker.
const script = String.raw`exec 2>/dev/null
PATH=/usr/bin:/bin
LC_ALL=C
export PATH LC_ALL
unsupported() { printf '%s\n' 'NS_SSH_UNSUPPORTED'; exit 0; }

cpu_ticks() {
  awk 'NR == 1 {
    if ($1 != "cpu" || NF < 9) exit 1
    for (i=2;i<=9;i++) if ($i !~ /^[0-9]+$/ || length($i)>20) exit 1
    printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n",$2,$3,$4,$5,$6,$7,$8,$9
    ok=1; exit
  } END { if (!ok) exit 1 }' /proc/stat
}
first=$(cpu_ticks) || unsupported
sleep 1 || unsupported
second=$(cpu_ticks) || unsupported
at=$(date +%s) || unsupported

load=$(awk 'NR==1 && NF>=3 {printf "%s\t%s\t%s",$1,$2,$3; ok=1} END {if(!ok) exit 1}' /proc/loadavg) || unsupported
up=$(awk 'NR==1 && NF>=1 {print $1; ok=1} END {if(!ok) exit 1}' /proc/uptime) || unsupported
mem=$({ free -k || printf '!failure\n'; } | awk '
  $1=="Mem:" || $1=="Swap:" {
    if ($2 !~ /^[0-9]+$/ || $3 !~ /^[0-9]+$/) exit 1
    if ($1=="Mem:") m++; else s++
    printf "%s\t%s\t%s\n",($1=="Mem:" ? "memory" : "swap"),$3,$2
  }
  /^!failure$/ {bad=1}
  END {if(m!=1 || s!=1 || bad) exit 1}') || unsupported

# GNU df emits just these columns, so device names cannot shift the numbers.
# Keep the root overlay on containers. Ignore virtual filesystems and nested overlays.
disks=$({ df -lk --output=fstype,size,used,target || printf '!failure\n'; } | awk '
  NR==1 {header=($1=="Type"); next}
  /^!failure$/ {bad=1; next}
  $2 ~ /^[0-9]+$/ && $3 ~ /^[0-9]+$/ && $2+0>0 {
    t=$1; total=$2; used=$3; m=$0
    sub(/^[[:space:]]*[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+/,"",m)
    if (m !~ /^\// || length(m)>192 || m ~ /^\/(proc|sys|dev|run)(\/|$)/) next
    if (t ~ /^(tmpfs|devtmpfs|ramfs|proc|sysfs|cgroup2?|squashfs|nsfs|devpts|mqueue|debugfs|tracefs|securityfs|pstore|bpf|configfs|autofs|hugetlbfs|fusectl|efivarfs|binfmt_misc|rpc_pipefs)$/ || (t=="overlay" && m!="/")) next
    gsub(/[[:cntrl:]]/,"?",m)
    if (n<16 && !seen[m]++) {printf "disk\t%s\t%s\t%s\n",used,total,m; n++}
  }
  END {if(!header || bad) exit 1}') || unsupported

# comm is the kernel command name. RSS is KiB; pcpu is procps lifetime CPU.
procs=$({ ps -eo pid=,pcpu=,rss=,comm= --sort=-pcpu,pid || printf '!failure\n'; } | awk '
  /^!failure$/ {bad=1; next}
  n<12 && $1 ~ /^[0-9]+$/ && $2 ~ /^[0-9]+([.][0-9]+)?$/ && $3 ~ /^[0-9]+$/ && NF>=4 {
    p=$1; cpu=$2; rss=$3; name=$0
    sub(/^[[:space:]]*[0-9]+[[:space:]]+[0-9.]+[[:space:]]+[0-9]+[[:space:]]+/,"",name)
    sub(/ <defunct>$/,"",name); gsub(/[[:cntrl:]]/,"?",name)
    printf "process\t%s\t%s\t%s\t%s\n",p,cpu,rss,substr(name,1,64); n++
  }
  END {if(!n || bad) exit 1}') || unsupported

printf 'NS_SSH_V1\nat\t%s\ncpu1\t%s\ncpu2\t%s\nload\t%s\nuptime\t%s\n' "$at" "$first" "$second" "$load" "$up"
printf '%s\n' "$mem"
if [ -n "$disks" ]; then printf '%s\n' "$disks"; fi
printf '%s\n' "$procs" 'end'
`;

const fail = () => { throw Error('ssh_output'); };
const MAX_OUTPUT = 16384;
function uint(s) {
  if (!/^\d{1,16}$/.test(s)) fail();
  const n = Number(s);
  if (!Number.isSafeInteger(n)) fail();
  return n;
}
function scaled(s, unit) {
  const n = uint(s) * unit;
  if (!Number.isSafeInteger(n)) fail();
  return n;
}
function decimal(s) {
  if (!/^\d{1,15}(?:\.\d{1,9})?$/.test(s)) fail();
  return Number(s);
}
function usage(fields) {
  const used = scaled(fields[0],1024), total = scaled(fields[1],1024);
  if (used > total) fail();
  return {used,total};
}
function label(s, limit) {
  if (Buffer.byteLength(s)>limit) fail();
  const v = s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,'?').trim();
  if (!v) fail();
  return v;
}
// Sum deltas of the first eight counters. Guest time is already in user/nice.
// Linux permits iowait to decrease; discard its negative contribution only.
function aggregate(a,b) {
  let total=0n, idle=0n;
  for (let i=0;i<8;i++) {
    let delta=b[i]-a[i];
    if (delta<0n) { if (i!==4) fail(); delta=0n; }
    total+=delta;
    if (i===3 || i===4) idle+=delta;
  }
  if (total===0n) fail();
  return 100 * Number(total-idle) / Number(total);
}

function parseSample(stdout) {
  if (typeof stdout!=='string' && !Buffer.isBuffer(stdout)) fail();
  if (stdout.length>MAX_OUTPUT || Buffer.byteLength(stdout)>MAX_OUTPUT) fail();
  if (Buffer.isBuffer(stdout)) {
    try { stdout=new TextDecoder('utf-8',{fatal:true}).decode(stdout); } catch { fail(); }
  }
  const lines=stdout.replace(/\r\n/g,'\n').replace(/\n$/,'').split('\n');
  if (lines.length===1 && lines[0]==='NS_SSH_UNSUPPORTED') throw Error('ssh_unsupported');
  if (lines.length>37 || lines.shift()!=='NS_SSH_V1' || lines.pop()!=='end') fail();
  const result={disks:[],processes:[]}, seen=new Set(), mounts=new Set(), pids=new Set();
  const lengths={at:1,cpu1:8,cpu2:8,load:3,uptime:1,memory:2,swap:2,disk:3,process:4};
  let first, second;
  for (const line of lines) {
    const [key,...v]=line.split('\t');
    if (!Object.hasOwn(lengths,key) || v.length!==lengths[key]) fail();
    if (key!=='disk' && key!=='process' && seen.has(key)) fail();
    seen.add(key);
    switch (key) {
      case 'at':
        result.at=scaled(v[0],1000);
        if (result.at>8640000000000000) fail();
        break;
      case 'load': result.load=v.map(decimal); break;
      case 'uptime': result.uptime=decimal(v[0]); break;
      case 'cpu1': case 'cpu2': {
        const ticks=v.map(s=>{
          if (!/^\d{1,20}$/.test(s)) fail();
          const n=BigInt(s);
          if (n>0xffffffffffffffffn) fail();
          return n;
        });
        if (key==='cpu1') first=ticks; else second=ticks;
        break;
      }
      case 'memory': case 'swap':
        result[key]=usage(v);
        if (key==='memory' && result.memory.total===0) fail();
        break;
      case 'disk': {
        const mount=label(v[2],192), space=usage(v);
        if (!mount.startsWith('/') || mounts.has(mount) || !space.total || result.disks.length>=16) fail();
        mounts.add(mount); result.disks.push({mount,...space});
        break;
      }
      case 'process': {
        const pid=uint(v[0]), name=label(v[3],64);
        if (!pid || pid>2147483647 || pids.has(pid) || result.processes.length>=12) fail();
        pids.add(pid); result.processes.push({pid,name,cpu:decimal(v[1]),memory:scaled(v[2],1024)});
        break;
      }
    }
  }
  for (const key of ['at','cpu1','cpu2','load','uptime','memory','swap','process']) if (!seen.has(key)) fail();
  result.cpu=aggregate(first,second);
  result.processes.sort((a,b)=>b.cpu-a.cpu || a.pid-b.pid);
  return result;
}

module.exports={script,parseSample};
