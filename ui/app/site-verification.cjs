'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { activeSiteView, siteCondition } = require('./site-ops.cjs');
const { actionable } = require('./module-host.cjs');
const { atomic } = require('../updater/common.cjs');

// The legacy enterprise adapter is never provisioned in the public build.
const ADMIN_ORIGIN = 'https://legacy.invalid';
const B2B_SITE = 'b2b_center';
const validSite = id => typeof id === 'string' && id.length > 0 && id.length <= 96 && !/[^a-z0-9_]/.test(id);
const validSource = id => typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[^A-Za-z0-9_-]/.test(id);

async function openSiteBrowser(url, openExternal) {
  const executable = path.join(os.homedir(), '.local', 'share', 'ego', 'active_version_dir',
    process.platform === 'win32' ? 'ego-browser.exe' : 'ego-browser');
  if (fs.statSync(executable, {throwIfNoEntry:false})?.isFile()) {
    const title = 'NotchShare ' + new URL(url).pathname.split('/').pop() + ' ' + Date.now();
    const script = `const task = await taskSpace(${JSON.stringify(title)});
      try {
        await task.page("p1").goto(${JSON.stringify(url)}, { timeout: 15000 });
        await task.handOff();
      } catch (error) {
        await task.finish({ keep: [] });
        throw error;
      }`;
    try {
      await execFile(executable, ['nodejs', '-e', script], {timeout:25000, windowsHide:true});
      return;
    } catch {
      // The site's existing HTTPS administrator session also works in the system browser.
    }
  }
  await openExternal(url);
}

function portalBindings(file) {
  try {
    if (fs.statSync(file).size > 32 * 1024) return new Set();
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (config.schema !== 1 || !config.sources || typeof config.sources !== 'object' || Array.isArray(config.sources)) return new Set();
    return new Set(Object.entries(config.sources).filter(([id, origin]) =>
      validSource(id) && origin === ADMIN_ORIGIN).map(([id]) => id));
  } catch {
    return new Set();
  }
}

function b2bImage(view, source, bindings, now) {
  return view.requests?.find(request =>
    (request.server === source || (bindings.has(source) && bindings.has(request.server))) &&
    request.id.length === 40 && /^captcha-[0-9a-f]{32}$/.test(request.id) &&
    actionable(view, request, now / 1000));
}

function manualKind(site, at) {
  if (!site || !validSite(site.site_id)) return;
  const condition = siteCondition(site, at);
  if (condition === 'login') return 'login';
  if (condition === 'issue' && site.status === 'waiting_verification' &&
    site.display_status === 'waiting_verification') return 'verification';
}

function siteVerification({ file, state, openBrowser, openDesktop, isOnline, now = Date.now }) {
  const bindings = portalBindings(file);
  const opened = new Map();
  const mutedFile = path.join(path.dirname(file), 'site-verification-muted.json');
  const muted = new Set();
  let muteStorageError = false;
  try {
    if (fs.statSync(mutedFile).size > 768 * 1024) throw Error('storage_error');
    const saved = JSON.parse(fs.readFileSync(mutedFile, 'utf8'));
    if (saved.schema !== 1 || !Array.isArray(saved.sites) || saved.sites.length > 2048) throw Error('storage_error');
    for (const key of saved.sites) {
      const split = typeof key === 'string' ? key.lastIndexOf('/') : -1;
      const source = split > 0 && key.slice(0, split);
      if ((source === ADMIN_ORIGIN || validSource(source)) && validSite(key.slice(split + 1))) muted.add(key);
    }
  } catch (error) {
    muteStorageError = error.code !== 'ENOENT';
  }
  let opening = false, openedUntil = 0, lastUrl;
  function taskKey(source, id) {
    return (bindings.has(source) ? ADMIN_ORIGIN : source) + '/' + id;
  }
  return {
    mutedSites() {
      const names = new Map();
      for (const server of activeSiteView(state())?.servers || []) {
        if (!server.allowed) continue;
        for (const site of server.site_ops?.sites || []) names.set(taskKey(server.id, site.site_id), site.name);
      }
      return [...muted].map(key => ({key, name:names.get(key)||key.split('/').at(-1)}));
    },
    unmute(key) {
      if (typeof key !== 'string' || !muted.has(key)) throw Error('invalid_target');
      if (muteStorageError) throw Error('storage_error');
      try { atomic(mutedFile,{schema:1,sites:[...muted].filter(item=>item!==key)}); }
      catch { throw Error('storage_error'); }
      muted.delete(key);
      return true;
    },
    isMuted(source, id) {
      return muted.has(taskKey(source, id));
    },
    mute(source, id) {
      if (!validSource(source) || !validSite(id)) throw Error('invalid_target');
      const key = taskKey(source, id);
      if (muted.has(key)) return true;
      const server = activeSiteView(state())?.servers.find(item => item.id === source && item.allowed);
      if (!server?.site_ops?.sites.some(site => site.site_id === id)) throw Error('unavailable');
      if (muteStorageError || muted.size >= 2048) throw Error('storage_error');
      try {
        atomic(mutedFile, {schema:1, sites:[...muted,key]});
      } catch {
        throw Error('storage_error');
      }
      muted.add(key);
      opened.delete(key);
      return true;
    },
    view(modules) {
      const view = activeSiteView(modules);
      const connected = isOnline();
      return Object.fromEntries((view?.servers || []).filter(server => server.allowed).map(server => {
        const online = connected && server.online && server.site_ops?.status === 'ok';
        return [server.id, {
          online,
          portal: bindings.has(server.id),
          imageExpires: online ? b2bImage(view, server.id, bindings, now())?.expires ?? 0 : 0,
        }];
      }));
    },
    tasks(modules) {
      const view = activeSiteView(modules);
      const at = now();
      const tasks = new Map(), restored = new Map();
      if (!isOnline()) return [];
      for (const server of view?.servers || []) {
        if (!server.allowed || !server.online || server.site_ops?.status !== 'ok') continue;
        for (const site of server.site_ops.sites) {
          const key = taskKey(server.id, site.site_id);
          if (muted.has(key)) continue;
          const observed = Date.parse(site.observed_at);
          if (siteCondition(site, at) === 'healthy') restored.set(key, Math.max(observed, restored.get(key) || 0));
          const kind = manualKind(site, at);
          if (!kind || (site.site_id === B2B_SITE && b2bImage(view, server.id, bindings, at))) continue;
          const task = {source:server.id, site:site.site_id, name:site.name, kind,
            canOpen:bindings.has(server.id), at:observed};
          if (!tasks.has(key) || tasks.get(key).at < task.at) tasks.set(key, task);
        }
      }
      for (const [key, observed] of restored) {
        if (tasks.has(key) && tasks.get(key).at > observed) continue;
        tasks.delete(key);
        opened.delete(key);
      }
      return [...tasks].sort(([, a], [, b]) => b.at - a.at).map(([key, task]) => {
        if (opened.has(key) && opened.get(key) !== task.kind) opened.delete(key);
        return {...task, attention:!opened.has(key)};
      });
    },
    async open(source, id) {
      if (!validSource(source) || !validSite(id)) throw Error('invalid_target');
      const view = activeSiteView(state());
      const server = view?.servers.find(item => item.id === source && item.allowed);
      if (!server) throw Error('unauthorized');
      if (!isOnline() || !server.online || server.site_ops?.status === 'offline') throw Error('offline');
      const site = server.site_ops?.status === 'ok' && server.site_ops.sites.find(item => item.site_id === id);
      const at = now();
      const kind = manualKind(site, at);
      if (!kind) throw Error('unavailable');
      const image = id === B2B_SITE && b2bImage(view, source, bindings, at);
      if (image) {
        if (!openDesktop(image)) throw Error('unavailable');
        return 'desktop';
      }
      if (!bindings.has(source)) throw Error('unconfigured');
      const url = ADMIN_ORIGIN + '/admin/site-verification/' + id;
      if (opening || (url === lastUrl && at < openedUntil)) return 'duplicate';
      opening = true;
      try {
        await openBrowser(url);
        lastUrl = url;
        openedUntil = now() + 1500;
        opened.set(taskKey(source, id), kind);
        while (opened.size > 1024) opened.delete(opened.keys().next().value);
        return 'opened';
      } catch {
        throw Error('browser_failed');
      } finally {
        opening = false;
      }
    },
  };
}

module.exports = { siteVerification, openSiteBrowser };
