'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { atomic } = require('../updater/common.cjs');
const { ENDPOINTS } = require('./kimi.cjs');
const { PROTOCOLS, isModelId, isLocal, baseUrl, discoverModels, streamModel } = require('./model-transports.cjs');
const { CODEX_PROFILE } = require('./codex-account.cjs');

const LEGACY = 'legacy-kimi-code';
const validId = id => typeof id === 'string' && /^[a-z0-9-]{1,80}$/.test(id);
const validKey = key => typeof key === 'string' && /^[\x21-\x7e]{1,4096}$/.test(key);
const contains = (profiles, selection) => profiles.some(profile =>
  profile.id === selection?.profileId && profile.models.includes(selection.model));
const fallback = profiles => profiles.length ? { profileId: profiles[0].id, model: profiles[0].models[0] } : null;

class ModelProfiles {
  constructor({ directory, storage, kimi, codex, changed = () => {}, fetch = globalThis.fetch }) {
    Object.assign(this, { storage, kimi, codex, changed, fetch });
    this.file = path.join(directory, 'ai-model-profiles.encrypted.json');
    this.active = new Map();
  }

  read() {
    try {
      const info = fs.lstatSync(this.file);
      if (!info.isFile() || info.size > 2 * 1024 * 1024) throw Error();
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (data.schema !== 1 || !Array.isArray(data.profiles) || data.profiles.length > 100) throw Error();
      const ids = new Set();
      for (const p of data.profiles) {
        if (!p || !validId(p.id) || p.id === LEGACY || p.id === CODEX_PROFILE || ids.has(p.id) || typeof p.name !== 'string' ||
            !p.name.trim() || p.name.length > 80 || !PROTOCOLS.includes(p.protocol) || baseUrl(p.url, p.protocol) !== p.url ||
            !Array.isArray(p.models) || !p.models.length || p.models.length > 64 || !p.models.every(isModelId) ||
            !(p.encrypted === null && isLocal(p.url)) && typeof p.encrypted !== 'string') throw Error();
        ids.add(p.id);
      }
      return data;
    } catch (error) {
      if (error.code === 'ENOENT') return { schema: 1, profiles: [], selected: null };
      throw Error('model_storage');
    }
  }

  legacyProfile() {
    try {
      const kimi = this.kimi.status();
      if (kimi.configured) {
        return { id: LEGACY, name: 'Kimi Code', protocol: 'chat', url: ENDPOINTS[kimi.region],
          models: [kimi.model], hasKey: true, legacy: true };
      }
    } catch { /* A legacy file error must not hide working chat profiles. */ }
  }

  status(data = this.read()) {
    const profiles = data.profiles.map(({ id, name, protocol, url, models, encrypted }) =>
      ({ id, name, protocol, url, models, hasKey: encrypted !== null }));
    const legacy = this.legacyProfile();
    if (legacy) profiles.unshift(legacy);
    const account = this.codex?.profile();
    if (account) profiles.unshift(account);
    return { secure: this.kimi.available(), profiles, selected: contains(profiles, data.selected) ? data.selected : fallback(profiles),
      ...(this.codex ? { account: this.codex.view() } : {}) };
  }

  write(data) {
    try { atomic(this.file, data); } catch { throw Error('model_storage'); }
    const status = this.status(data);
    this.changed(status);
    return status;
  }

  credentials(fields, previous) {
    const { protocol } = fields;
    const url = baseUrl(fields.url, protocol);
    const key = typeof fields.key === 'string' ? fields.key.trim() : '';
    if (key && !validKey(key)) throw Error('model_config');
    if (key) return { protocol, url, key };
    if (previous?.protocol === protocol && previous.url === url && previous.encrypted !== null) {
      if (!this.kimi.available()) throw Error('model_key_store');
      try {
        const saved = this.storage.decryptString(Buffer.from(previous.encrypted, 'base64'));
        if (!validKey(saved)) throw Error();
        return { protocol, url, key: saved };
      } catch { throw Error('model_key_store'); }
    }
    if (!isLocal(url)) throw Error('model_missing_key');
    return { protocol, url, key: '' };
  }

  find(data, id) {
    if (!id) return null;
    const previous = data.profiles.find(profile => profile.id === id);
    if (!previous) throw Error('model_config');
    return previous;
  }

  save(fields = {}) {
    const data = this.read();
    const previous = this.find(data, fields.id);
    const name = typeof fields.name === 'string' ? fields.name.trim() : '';
    if (!name || name.length > 80 || !Array.isArray(fields.models) || !fields.models.length ||
        fields.models.length > 64 || !fields.models.every(isModelId) || (!previous && data.profiles.length >= 100)) throw Error('model_config');
    const { protocol, url, key } = this.credentials(fields, previous);
    let encrypted = null;
    if (key) {
      if (!this.kimi.available()) throw Error('model_key_store');
      try {
        encrypted = fields.key?.trim()
          ? this.storage.encryptString(key).toString('base64')
          : previous.encrypted;
      } catch { throw Error('model_key_store'); }
    }
    const profile = { id: previous?.id || randomUUID(), name, protocol, url, models: [...new Set(fields.models)], encrypted };
    const profiles = previous ? data.profiles.map(item => item.id === previous.id ? profile : item) : [...data.profiles, profile];
    const next = { ...data, profiles, selected: this.status(data).selected };
    next.selected = this.status(next).selected;
    return this.write(next);
  }

  remove(id) {
    const data = this.read();
    const previous = this.find(data, id);
    if (!previous) throw Error('model_config');
    const next = { ...data, profiles: data.profiles.filter(profile => profile.id !== id) };
    next.selected = this.status(next).selected;
    return this.write(next);
  }

  select(selection) {
    const data = this.read();
    if (!contains(this.status(data).profiles, selection)) throw Error('model_config');
    const { profileId, model } = selection;
    return this.write({ ...data, selected: { profileId, model } });
  }

  async discover(fields = {}) {
    const config = this.credentials(fields, this.find(this.read(), fields.id));
    try {
      const models = await discoverModels(this.fetch, config, AbortSignal.timeout(15000));
      if (!models.length) throw Error('model_not_found');
      return { models };
    } catch (error) {
      throw Error(/^model_[a-z_]+$/.test(error.message) ? error.message : 'model_network');
    }
  }

  async chat({ id, selection, messages, effort } = {}, emit) {
    if (!validId(id) || this.active.has(id) || this.kimi.active.has(id) ||
        this.active.size + this.kimi.active.size >= 4) throw Error('model_busy');
    if (!Array.isArray(messages) || !messages.length || messages.length > 256 || JSON.stringify(messages).length > 1024 * 1024 ||
        !messages.every(m => m && ['system', 'user', 'assistant'].includes(m.role) && typeof m.content === 'string')) throw Error('model_context');
    const data = this.read();
    const status = this.status(data);
    const chosen = selection || status.selected;
    if (!chosen) throw Error('model_missing_selection');
    if (!contains(status.profiles, chosen)) throw Error('model_config');
    if (chosen.profileId === LEGACY) return this.kimi.chat({ id, messages, effort }, emit);
    const controller = new AbortController();
    this.active.set(id, controller);
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      const context = messages.map(({ role, content }) => ({ role, content }));
      const chunk = (text, reasoning = '') => emit({ id, type: 'chunk', text, reasoning });
      if (chosen.profileId === CODEX_PROFILE) {
        await this.codex.chat(chosen.model, context, effort, controller.signal, chunk);
      } else {
        const profile = this.find(data, chosen.profileId);
        const config = this.credentials(profile, profile);
        await streamModel(this.fetch, config, chosen.model, context, effort, controller.signal, chunk);
      }
      return { completed: true };
    } catch (error) {
      if (controller.signal.aborted) throw Error('model_timeout');
      throw Error(/^model_[a-z_]+$/.test(error.message) ? error.message : 'model_network');
    } finally {
      clearTimeout(timer);
      this.active.delete(id);
    }
  }

  abort(id) {
    this.active.get(id)?.abort();
    return this.kimi.abort(id);
  }

  close() {
    for (const controller of this.active.values()) controller.abort();
    this.active.clear();
  }
}

module.exports = { ModelProfiles };
