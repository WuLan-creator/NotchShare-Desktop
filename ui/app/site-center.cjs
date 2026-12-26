'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {atomic} = require('../updater/common.cjs');
const contract = require('./site-v2-contract.cjs');
const transport = require('./site-v2-transport.cjs');
const {createSites} = require('./island-studio/live-sites.cjs');
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const LIMIT = 8;
const MAX_FILE_BYTES = 1024 * 1024;
const ACTIVE_MS = 3000;
const STATUS_MS = 60000;
const RECOVERY_MS = 5000;
const alerts = require('./site-alerts.cjs');
const MAX_SNOOZES = 256;
const PENDING_MS = 15 * 60000;
const error = code => {throw Error(code);};

function credentialStore(storage) {
  const backend = storage?.getSelectedStorageBackend?.();
  if (!storage?.isEncryptionAvailable() || ['basic_text','unknown'].includes(backend) ||
      (process.platform === 'linux' && !['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(backend))) error('credential_locked');
}

function freshRow(config) {
  return {config, pending:config.submission, phase:'unconfirmed', next:0, incidents:new Map(), recovered:new Map()};
}

class SiteCenter {
  constructor({directory,storage,localDemo=false,online=()=>true,locked=()=>false,changed=()=>{},
    exchange=transport.exchange,now=Date.now}) {
    Object.assign(this,{storage,localDemo,online,locked,changed,exchange,now});
    this.file = path.join(directory,'site-v2.json');
    this.rows = new Map();
    this.previews = new Map();
    this.running = new Map();
    this.readOnly = createSites();
    this.enabled = false;
    this.failure = '';
    try {
      const st = fs.lstatSync(this.file);
      if (!st.isFile() || st.size>MAX_FILE_BYTES) error('storage_error');
      const data = JSON.parse(fs.readFileSync(this.file,'utf8'));
      if (data.version!==1 || !Array.isArray(data.sources) || data.sources.length>LIMIT) error('storage_error');
      for (const row of data.sources) {
        if (!uuid.test(row.id) || this.rows.has(row.id) || typeof row.name!=='string' ||
            row.name.length>160 || typeof row.canAct!=='boolean' ||
            typeof row.sealed!=='string' || row.sealed.length>16000) error('storage_error');
        // The old connection-wide timestamp cannot identify the alert the user clicked.
        delete row.mutedUntil;
        alerts.validate(row.episodes);
        if (row.snoozes!==undefined && (!Array.isArray(row.snoozes) || row.snoozes.length>MAX_SNOOZES ||
            row.snoozes.some(item=>typeof item?.pageId!=='string' || !/^[A-Za-z0-9_-]{1,96}$/.test(item.pageId) ||
              !Number.isSafeInteger(item.until) || (item.since!==undefined && typeof item.since!=='string')))) error('storage_error');
        if (transport.endpoint(row.endpoint,localDemo)!==row.endpoint) error('storage_error');
        if (row.submission) {
          const item = row.submission;
          if (!uuid.test(item.id) || typeof item.task!=='string' || item.task.length>128 ||
              !Number.isSafeInteger(item.at) || !Number.isSafeInteger(item.revision) ||
              !Number.isSafeInteger(item.expires)) error('storage_error');
        }
        this.rows.set(row.id,freshRow(row));
      }
    } catch (e) {
      if (e.code!=='ENOENT') { this.rows.clear(); this.failure = 'storage_error'; }
    }
  }

  persist(rows) {
    if (this.failure) error(this.failure);
    try { atomic(this.file,{version:1,sources:[...rows.values()].map(row=>row.config)}); }
    catch { error('storage_error'); }
  }

  seal(config, token) {
    credentialStore(this.storage);
    return this.storage.encryptString(JSON.stringify([config.id, config.endpoint, config.canAct, token])).toString('base64');
  }
  token(row) {
    credentialStore(this.storage);
    const c = row.config;
    try {
      const [id, endpoint, canAct, token] = JSON.parse(this.storage.decryptString(Buffer.from(c.sealed,'base64')));
      if (id!==c.id || endpoint!==c.endpoint || canAct!==c.canAct || typeof token!=='string' ||
          !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) error('credential_locked');
      return token;
    } catch { error('credential_locked'); }
  }

  async preview({endpoint,code,canAct}) {
    if (this.failure) error(this.failure);
    if (this.locked() || !this.online()) error('site_unavailable');
    if (typeof canAct!=='boolean' || typeof code!=='string' ||
        !/^[A-Za-z0-9_-]{4,96}$/.test(code)) error('invalid_pairing');
    const base = transport.endpoint(endpoint,this.localDemo);
    if ([...this.rows.values()].some(row=>row.config.endpoint===base)) error('already_connected');
    credentialStore(this.storage);
    if (this.rows.size>=LIMIT || this.previews.size+Number(!!this.enrolling)>=LIMIT) error('source_limit');
    if (this.enrolling) error('site_busy');
    const controller = new AbortController();
    this.enrolling = controller;
    const opts = {localDemo:this.localDemo,signal:controller.signal};
    try {
      const scopes = canAct ? ['status','tasks'] : ['status'];
      const reply = await this.exchange(base,'enroll',{...opts,body:{code,scopes}});
      if (reply.status!==200) error('invalid_pairing');
      const grant = contract.grant(reply.data,scopes);
      const view = await this.exchange(base,'snapshot',{...opts,token:grant.token});
      if (view.status!==200 || JSON.stringify(view.data).includes(grant.token)) error('invalid_snapshot');
      controller.signal.throwIfAborted();
      if (this.locked()) error('site_unavailable');
      const doc = contract.snapshot(view.data,{canAct:grant.scopes.includes('tasks'),now:this.now()});
      const c = {id:randomUUID(),episodes:[],name:doc.site.name,endpoint:base,canAct:grant.scopes.includes('tasks')};
      c.sealed = this.seal(c,grant.token);
      const row = freshRow(c);
      this.previews.set(c.id,{row,expires:this.now()+120000});
      this.schedule();
      return {id:c.id,name:c.name,canAct:c.canAct,status:doc.status};
    } finally { this.enrolling = undefined; }
  }

  save({id}) {
    if (this.locked()) error('site_unavailable');
    const prev = this.previews.get(id);
    if (!prev || prev.expires<=this.now()) error('preview_expired');
    if (this.rows.size>=LIMIT) error('source_limit');
    if ([...this.rows.values()].some(row=>row.config.endpoint===prev.row.config.endpoint)) error('already_connected');
    const rows = new Map(this.rows).set(id,prev.row);
    this.persist(rows);
    this.rows = rows; this.previews.delete(id);
    this.changed(); this.schedule(0);
    return true;
  }

  remove({sourceId}) {
    if (this.locked() || !this.rows.has(sourceId)) error('invalid_source');
    const rows = new Map(this.rows);
    rows.delete(sourceId);
    this.persist(rows);
    this.rows = rows;
    this.running.get(sourceId)?.abort();
    this.changed(); this.schedule();
    return true;
  }

  snooze({sourceId,noticeId,choice='hour'}) {
    const row = this.rows.get(sourceId), now = this.now();
    if (!row || this.availability(row,now)!=='online') error('invalid_source');
    alerts.choose(row,noticeId,choice,now,fields=>this.changeConfig(row,fields));
    this.changed(); this.schedule();
    return true;
  }

  changeConfig(row, fields) {
    const previous = row.config;
    row.config = {...previous,...fields};
    try { this.persist(this.rows); } catch (e) { row.config = previous; throw e; }
  }

  setPending(row, submission) {
    this.changeConfig(row,{submission});
    row.pending = submission;
    row.appliedPendingExpiry=false;
  }

  observe(row,doc,now) {
    alerts.observe(row,doc,now,fields=>this.changeConfig(row,fields));
  }

  async read(row) {
    const id = row.config.id;
    const cancel = new AbortController();
    this.running.set(id,cancel);
    try {
      const token = this.token(row);
      const reply = await this.exchange(row.config.endpoint,'snapshot',{
        token,tag:row.tag,localDemo:this.localDemo,signal:cancel.signal});
      if (cancel.signal.aborted || !this.online() || this.locked() || this.rows.get(id)!==row) return;
      if ([401,403].includes(reply.status)) {
        row.phase = 'auth'; row.doc = row.tag = undefined;
        return;
      }
      const now = this.now();
      if (reply.status===200) {
        if (JSON.stringify(reply.data).includes(token)) error('invalid_snapshot');
        const doc = contract.snapshot(reply.data,{canAct:row.config.canAct,now});
        if (row.doc && Date.parse(doc.observed_at)<Date.parse(row.doc.observed_at)) error('invalid_snapshot');
        row.doc = doc;
        row.tag = reply.tag;
        if (Date.parse(doc.observed_at)+doc.ttl_seconds*1000>now) this.observe(row,doc,now);
      } else if (reply.status!==304 || !row.doc) error('invalid_snapshot');
      row.phase = 'online';
      if (row.pending) {
        const receipt = row.doc.receipts?.find(r=>r.request_id===row.pending.id &&
          r.task_id===row.pending.task && r.revision===row.pending.revision);
        if (receipt) {
          row.receipt = {task_id:receipt.task_id,revision:receipt.revision,state:receipt.state};
          this.setPending(row,undefined);
        }
      }
    } catch (e) {
      if (!cancel.signal.aborted) row.phase = e.message==='credential_locked'?'auth':'unconfirmed';
    } finally {
      this.running.delete(id);
      row.next = this.now() + (row.phase==='auth'?STATUS_MS:row.config.canAct?ACTIVE_MS:STATUS_MS);
      this.changed(); this.schedule();
    }
  }

  availability(row, now) {
    if (this.locked() || !this.online()) return 'unconfirmed';
    if (row.phase==='auth') return 'auth';
    if (row.phase!=='online' || !row.doc ||
        Date.parse(row.doc.observed_at) + row.doc.ttl_seconds*1000 <= now) return 'unconfirmed';
    return 'online';
  }

  task({sourceId,taskId,revision}) {
    const row = this.rows.get(sourceId);
    const now = this.now();
    if (!row || !row.config.canAct || this.availability(row,now)!=='online') error('site_unavailable');
    const task = row.doc.tasks?.find(t=>t.id===taskId && t.revision===revision);
    if (!task || (task.state && task.state!=='pending') || Date.parse(task.expires_at)<=now) error('task_expired');
    return {row,task,now};
  }

  image(fields) {
    const {task} = this.task(fields);
    if (task.kind!=='captcha' || !['image/png','image/jpeg'].includes(task.image?.mime)) error('invalid_image');
    return 'data:'+task.image.mime+';base64,'+task.image.data;
  }

  noticeURL({sourceId,noticeId}) {
    const row = this.rows.get(sourceId);
    if (!row || this.availability(row,this.now())!=='online') error('site_unavailable');
    const notice = [...row.incidents].find(([,item])=>item.id===noticeId);
    const path = notice && row.doc.status.find(sample=>sample.id===notice[0])?.action_path;
    if (!path) error('site_unavailable');
    return new URL(path,row.config.endpoint).href;
  }

  async submit(fields) {
    const {row,task,now} = this.task(fields);
    if (row.busy || row.pending) error('site_busy');
    const {option,answer,refresh,confirmed} = fields;
    if (task.options?.some(o=>o.id===option && (o.confirm || o.style==='danger')) && confirmed!==true) error('confirmation_required');
    const id = randomUUID();
    const body = contract.action(task,
      {...(option!==undefined&&{option}), ...(answer!==undefined&&{answer}), ...(refresh!==undefined&&{refresh})}, id, now);
    const token = this.token(row);
    const cancel = new AbortController();
    this.setPending(row,{id,task:task.id,revision:task.revision,at:now,expires:Date.parse(task.expires_at)});
    row.busy = cancel;
    row.receipt = undefined;
    this.changed();
    try {
      const reply = await this.exchange(row.config.endpoint,'action',{
        body,token,localDemo:this.localDemo,signal:cancel.signal});
      if (reply.status===409 || reply.status===410) {
        this.setPending(row,undefined);
        row.receipt = {task_id:task.id,revision:task.revision,state:reply.status===409?'handled_elsewhere':'expired'};
        row.phase = 'unconfirmed'; row.tag = undefined;
        error(reply.status===409?'handled_elsewhere':'task_expired');
      }
      if ([401,403].includes(reply.status)) {
        this.setPending(row,undefined); row.phase = 'auth'; row.doc = row.tag = undefined;
        error('credential_locked');
      }
      if (reply.status!==202 || reply.data?.accepted!==true) error('action_unconfirmed');
      return true;
    } catch(e) {
      if (row.pending) error('action_unconfirmed');
      throw e;
    } finally {
      row.busy = undefined;
      row.next = 0;
      this.changed(); this.schedule(0);
    }
  }

  view(readOnlyState, isMuted) {
    const now = this.now();
    return {locked:this.locked(),error:this.failure,
      ...(readOnlyState && {readOnly:this.readOnly.snapshot(readOnlyState,isMuted,now)}),
      sources:[...this.rows.values()].map(row=>{
      const {sealed,submission,snoozes,episodes,...config} = row.config;
      const availability = this.availability(row,now);
      const current = availability === 'online';
      const tasks = current && config.canAct ? (row.doc.tasks||[])
        .filter(t=>(!t.state || t.state==='pending') && Date.parse(t.expires_at)>now)
        .map(({image,...task})=>({...task,pending:!!row.pending||!!row.busy})) : [];
      const notices = alerts.list(row,now);
      const diagnostics=current ? row.doc.status.filter(s=>s.state!=='ok').map(
        ({id,name,state,reason,last_success_at,next_expected_at,attention})=>({id,name,state,reason,last_success_at,next_expected_at,attention})) : [];
      return {...config,availability,diagnostics,notices:current?notices:[],tasks,receipt:current?row.receipt:undefined};
    })};
  }

  start() { this.enabled = true; this.schedule(0); }
  schedule(delay) {
    if (!this.enabled) return;
    clearTimeout(this.timer);
    if (!this.rows.size && !this.previews.size) return;
    const now = this.now();
    const next = [...this.previews.values()].map(p=>p.expires);
    if (this.locked()||!this.online()) next.push(now+1000);
    else if (this.running.size<2) {
      for (const row of this.rows.values()) {
        if (!this.running.has(row.config.id) && !row.busy) next.push(row.next);
      }
    }
    for (const row of this.rows.values()) {
      for (const e of row.config.episodes||[]) {
        if(e.ack) continue;
        const start=e.until||e.at;
        if(start>now) next.push(start);
        if(start+alerts.hour>now) next.push(start+alerts.hour);
      }
      for (const event of row.recovered.values()) next.push(event.at+RECOVERY_MS);
      if (row.pending && !row.busy && !row.appliedPendingExpiry) {
        next.push(Math.max(row.pending.at+PENDING_MS,row.pending.expires));
      }
      if (row.phase!=='online' || !row.doc) continue;
      const expires = Date.parse(row.doc.observed_at)+row.doc.ttl_seconds*1000;
      if (expires>now) next.push(expires);
      for (const task of row.doc.tasks||[]) {
        const end=Date.parse(task.expires_at);
        if(end>now)next.push(end);
      }
    }
    if (!next.length && delay===undefined) return;
    this.timer = setTimeout(()=>this.tick(),delay??Math.max(50,Math.min(...next)-now));
    this.timer.unref?.();
  }
  tick() {
    const now = this.now();
    for (const [id,p] of this.previews) if (p.expires<=now) this.previews.delete(id);
    for (const row of this.rows.values()) {
      for (const [id,event] of row.recovered) if (now-event.at>=RECOVERY_MS) row.recovered.delete(id);
      if (row.pending && !row.busy && !row.appliedPendingExpiry &&
          now>=Math.max(row.pending.at+PENDING_MS,row.pending.expires)) {
        try { this.setPending(row,undefined); }
        catch { row.appliedPendingExpiry=true; }
      }
    }
    if (this.online() && !this.locked()) {
      for (const row of this.rows.values()) {
        if (this.running.size>=2) break;
        if (row.next<=now && !this.running.has(row.config.id) && !row.busy) void this.read(row);
      }
    }
    const key = JSON.stringify(this.view());
    if (key!==this.reported) {this.reported = key; this.changed();}
    this.schedule();
  }
  reset() {
    this.enrolling?.abort();
    this.previews.clear();
    for (const cancel of this.running.values()) cancel.abort();
    for (const row of this.rows.values()) {
      row.busy?.abort();
      row.phase='unconfirmed'; row.doc=row.tag=row.receipt=undefined; row.next=0;
    }
    this.changed(); this.schedule(0);
  }
  close() {this.enabled=false;clearTimeout(this.timer);this.reset();}
}

module.exports = {SiteCenter};
