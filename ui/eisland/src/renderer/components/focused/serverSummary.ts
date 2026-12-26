import type {CandidateState} from '@notchshare/../sdk/candidate';

export function serverSummary(state:CandidateState|null, now=Date.now()) {
  const servers=state?.modules?.views['server-ops']?.servers;
  const agent=servers?.find(server=>server.allowed&&server.online&&server.telemetry?.sample&&
    ['ok','partial'].includes(server.telemetry.status));
  const sample=agent?.telemetry?.sample;
  if(sample)return {source:agent?.name,cpu:sample.cpu_percent,memory:sample.memory?.used_percent,
    disks:sample.disks.map(disk=>({mount:disk.mount,used:disk.used_percent}))};
  const ssh=state?.sshOverview?.sample;
  if(!ssh||now<ssh.at||now-ssh.at>=45000)return null;
  return {source:state?.sshOverview?.host,cpu:ssh.cpu,memory:100*ssh.memory.used/ssh.memory.total,
    disks:ssh.disks.map(disk=>({mount:disk.mount,used:100*disk.used/disk.total}))};
}
