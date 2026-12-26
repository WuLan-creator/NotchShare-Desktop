import {expect,it} from 'vitest';
import type {CandidateState} from '@notchshare/../sdk/candidate';
import {serverSummary} from '../serverSummary';

it('uses the saved SSH sample when website status provides no hardware metrics',()=>{
  const at=100000;
  const state={
    modules:{views:{'server-ops':{servers:[{id:'feed-site',allowed:true,online:true}]}}},
    sshOverview:{host:'host.example',error:'',sample:{
      at,cpu:12.5,memory:{used:3,total:8},disks:[{mount:'/',used:9,total:10}],
    }},
  } as unknown as CandidateState;
  expect(serverSummary(state,at+1000)).toEqual({source:'host.example',cpu:12.5,memory:37.5,
    disks:[{mount:'/',used:90}]});
  expect(serverSummary(state,at+45000)).toBeNull();
});

it('preserves the hardware summary for an online agent',()=>{
  const state={modules:{views:{'server-ops':{servers:[
    {id:'feed-site',allowed:true,online:true},
    {name:'Production',allowed:true,online:true,telemetry:{status:'ok',sample:{
      cpu_percent:10,memory:{used_percent:20},disks:[{mount:'/',used_percent:30}],
    }}},
  ]}}}} as unknown as CandidateState;
  expect(serverSummary(state)).toEqual({source:'Production',cpu:10,memory:20,
    disks:[{mount:'/',used:30}]});
});
