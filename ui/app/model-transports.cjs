'use strict';
const PROTOCOLS = ['chat', 'responses', 'anthropic', 'anthropic-bearer', 'gemini'];
const isModelId = value => typeof value === 'string' && /^[a-zA-Z0-9._:/@-]{1,240}$/.test(value);
const isLocal = url => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
const route = { chat: '/chat/completions', responses: '/responses', anthropic: '/messages', 'anthropic-bearer': '/messages' };
const isAnthropic = protocol => protocol === 'anthropic' || protocol === 'anthropic-bearer';

function baseUrl(value, protocol) {
  if (!PROTOCOLS.includes(protocol) || typeof value !== 'string' || value.length > 1024) throw Error('model_config');
  let url;
  try { url = new URL(value.trim()); } catch { throw Error('model_config'); }
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal(url))) ||
      url.username || url.password || url.hash || url.search) throw Error('model_config');
  let prefix = url.pathname.replace(/\/+$/, '');
  const suffix = route[protocol];
  if (suffix && prefix.endsWith(suffix)) prefix = prefix.slice(0, -suffix.length);
  if (!prefix) prefix = protocol === 'gemini' ? '/v1beta' : '/v1';
  if (isAnthropic(protocol) && !/\/v1$/.test(prefix)) prefix += '/v1';
  if (protocol === 'gemini' && !/\/v1(beta\d*)?$/.test(prefix)) prefix += '/v1beta';
  return url.origin + prefix;
}

async function request(fetch, config, path, body, signal) {
  const { protocol, url, key } = config;
  const headers = { 'Content-Type': 'application/json', 'User-Agent': 'NotchShare/31' };
  if (isAnthropic(protocol)) {
    headers['anthropic-version'] = '2023-06-01';
    if (key && protocol === 'anthropic') headers['x-api-key'] = key;
    if (key && protocol === 'anthropic-bearer') headers.Authorization = 'Bearer ' + key;
  } else if (protocol === 'gemini') {
    if (key) headers['x-goog-api-key'] = key;
  } else if (key) {
    headers.Authorization = 'Bearer ' + key;
  }
  let response;
  try {
    response = await fetch(url + path, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      headers, redirect: 'error', signal });
  } catch {
    throw Error(signal.aborted ? 'model_timeout' : 'model_network');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const errors = { 401: 'model_auth', 403: 'model_permission', 404: 'model_not_found', 429: 'model_quota' };
    throw Error(errors[response.status] || 'model_provider');
  }
  return response;
}

async function* lines(response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error('model_response');
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (buffer.length > 1024 * 1024) throw Error('model_response');
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        yield buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
      }
      if (done) break;
    }
    if (buffer.trim()) yield buffer.trim();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function json(raw) {
  try { const value = JSON.parse(raw); if (value && typeof value === 'object') return value; } catch {}
  throw Error('model_response');
}

async function discoverModels(fetch, config, signal) {
  const { protocol, key } = config;
  const models = new Set();
  let cursor = '';
  for (let page = 0; page < 16 && models.size < 3000; page++) {
    const response = await request(fetch, config, '/models' + cursor, null, signal);
    let data = '';
    for await (const line of lines(response)) {
      data += line;
      if (data.length > 2 * 1024 * 1024) throw Error('model_response');
    }
    const value = json(data);
    const rows = protocol === 'gemini' ? value.models : value.data;
    if (!Array.isArray(rows)) throw Error('model_response');
    for (const item of rows) {
      if (protocol === 'gemini' && !item?.supportedGenerationMethods?.includes('generateContent')) continue;
      const id = protocol === 'gemini' ? item?.name?.slice(7) : item?.id;
      if (isModelId(id) && (!key || !id.includes(key))) models.add(id);
    }
    const next = protocol === 'gemini' ? value.nextPageToken : isAnthropic(protocol) && value.has_more ? value.last_id : null;
    if (typeof next !== 'string' || !next || next.length > 512) break;
    const nextCursor = '?' + new URLSearchParams({ [protocol === 'gemini' ? 'pageToken' : 'after_id']: next });
    if (cursor === nextCursor) break;
    cursor = nextCursor;
  }
  return [...models].sort((a, b) => a.localeCompare(b)).slice(0, 3000);
}

function chatRequest(config, model, messages, effort) {
  if (config.protocol === 'responses') {
    return ['/responses', { model, input: messages, stream: true, store: false }];
  }
  if (isAnthropic(config.protocol) || config.protocol === 'gemini') {
    const system = messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n');
    const turns = messages.filter(message => message.role !== 'system');
    if (isAnthropic(config.protocol)) {
      return ['/messages', { model, messages: turns, system: system || undefined, max_tokens: 4096, stream: true }];
    }
    return ['/models/' + encodeURIComponent(model) + ':streamGenerateContent?alt=sse', {
      contents: turns.map(({ role, content }) => ({ role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }] })),
      systemInstruction: system ? { parts: [{ text: system }] } : undefined,
    }];
  }
  const kimi = /^https:\/\/api\.kimi\.(com|ai)\/coding\/v1$/.test(config.url);
  return ['/chat/completions', {
    model, messages, stream: true, ...(kimi ? { reasoning_effort: effort === 'high' ? 'high' : 'low' } : {}),
  }];
}

function streamDelta(protocol, packet) {
  if (packet.error || ['error', 'response.failed'].includes(packet.type)) throw Error('model_provider');
  if (isAnthropic(protocol)) {
    if (packet.delta?.stop_reason === 'max_tokens') throw Error('model_context');
    return { text: packet.delta?.text, reasoning: packet.delta?.thinking, done: packet.type === 'message_stop' };
  }
  if (protocol === 'responses') {
    if (packet.type === 'response.incomplete') throw Error('model_interrupted');
    return {
      text: packet.type === 'response.output_text.delta' ? packet.delta : '',
      reasoning: packet.type === 'response.reasoning_summary_text.delta' ? packet.delta : '',
      done: packet.type === 'response.completed',
    };
  }
  if (protocol === 'gemini') {
    const candidate = packet.candidates?.[0];
    if (candidate?.finishReason === 'MAX_TOKENS') throw Error('model_context');
    if (packet.promptFeedback?.blockReason || (candidate?.finishReason && candidate.finishReason !== 'STOP')) throw Error('model_provider');
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    return {
      text: parts.filter(part => !part.thought).map(part => part.text).join(''),
      reasoning: parts.filter(part => part.thought).map(part => part.text).join(''),
      done: candidate?.finishReason === 'STOP',
    };
  }
  const choice = packet.choices?.[0];
  if (choice?.finish_reason === 'length') throw Error('model_context');
  if (choice?.finish_reason === 'content_filter') throw Error('model_provider');
  return { text: choice?.delta?.content, reasoning: choice?.delta?.reasoning_content, done: Boolean(choice?.finish_reason) };
}

async function streamModel(fetch, config, model, messages, effort, signal, emit) {
  const [endpoint, body] = chatRequest(config, model, messages, effort);
  const response = await request(fetch, config, endpoint, body, signal);
  let count = 0;
  for await (const line of lines(response)) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (!raw) continue;
    if (raw === '[DONE]' && config.protocol === 'chat') return;
    const delta = streamDelta(config.protocol, json(raw));
    const text = typeof delta.text === 'string' ? delta.text : '';
    const reasoning = typeof delta.reasoning === 'string' ? delta.reasoning : '';
    count += text.length + reasoning.length;
    if (count > 2 * 1024 * 1024) throw Error('model_context');
    if (text || reasoning) emit(text, reasoning);
    if (delta.done) return;
  }
  throw Error('model_interrupted');
}

module.exports = { PROTOCOLS, isModelId, isLocal, baseUrl, discoverModels, streamModel };
