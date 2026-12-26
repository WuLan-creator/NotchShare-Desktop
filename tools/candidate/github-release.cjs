'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { verify, verifyFile } = require('../../ui/updater/common.cjs');

const REPOSITORY = 'WuLan-creator/NotchShare-Desktop';
const API = 'https://api.github.com/repos/' + REPOSITORY;
const UPLOAD = 'https://uploads.github.com/repos/' + REPOSITORY;

function releaseFiles(directory, key) {
  const manifestPath = path.join(directory, 'manifest.json');
  if (fs.statSync(manifestPath).size > 65536) throw Error('invalid_signed_release');
  const manifestBytes = fs.readFileSync(manifestPath);
  const envelope = JSON.parse(manifestBytes.toString('utf8'));
  const files = {};
  const expected = {};
  let manifest;
  const platforms = ['win32','linux'];
  for (const platform of platforms) {
    const checked = verify(envelope, key, {platform, arch: 'x64', current: 0, runtime: '45.2.1'});
    manifest = checked.manifest;
    if (platform === 'win32' && manifest.targets?.['darwin-x64']) platforms.push('darwin');
    const filename = checked.asset.sha256 + '.tar.gz';
    files[filename] = path.join(directory, filename);
    verifyFile(files[filename], checked.asset);
    expected[filename] = checked.asset.sha256;
  }
  if (manifest.channel !== 'candidate' || !/^[0-9a-f]{40}$/.test(manifest.source_commit || '')) throw Error('unbound_release_source');
  if (manifest.version >= 100 && (platforms.length !== 3 || Object.keys(files).length !== 3 ||
      Object.keys(manifest.targets).length !== 3)) throw Error('three_desktop_targets_required');
  files['manifest.json'] = manifestPath;
  expected['manifest.json'] = crypto.createHash('sha256').update(manifestBytes).digest('hex');
  return {version: manifest.version, commit: manifest.source_commit, files, expected};
}

function publishToken() {
  if (process.env.NOTCH_GITHUB_PUBLISH_TOKEN) return process.env.NOTCH_GITHUB_PUBLISH_TOKEN;
  const result = spawnSync('git', ['credential', 'fill'], {
    input: 'protocol=https\nhost=github.com\nusername=WuLan-creator\n\n',
    encoding: 'utf8', env: {...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never'},
    timeout: 10000, windowsHide: true,
  });
  const entry = result.status === 0 && result.stdout.split(/\r?\n/).find(line => line.startsWith('password='));
  if (!entry) throw Error('github_publish_credential_unavailable');
  return entry.slice('password='.length);
}

async function publish(release, token, request = fetch) {
  const headers = {Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json'};
  async function call(url, options = {}) {
    const response = await request(url, {
      ...options, headers: {...headers, ...options.headers}, redirect: 'error',
      signal: AbortSignal.timeout(240000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error('github_release_http_' + response.status);
    }
    return response.json();
  }
  const repository = await call(API);
  if (!repository.private || repository.full_name !== REPOSITORY) throw Error('unexpected_release_repository');
  await call(API + '/commits/' + release.commit);
  const tag = 'notchshare-v' + release.version;
  const recent = await call(API + '/releases?per_page=100');
  let draft = recent.find(item => item.tag_name === tag);
  if (recent.some(item => !item.draft && !item.prerelease && /^notchshare-v[1-9]\d*$/.test(item.tag_name) &&
      Number(item.tag_name.slice('notchshare-v'.length)) > release.version)) throw Error('release_must_increase');
  const json = {'Content-Type': 'application/json'};
  if (draft && draft.target_commitish !== release.commit) throw Error('github_release_commit_mismatch');
  const notesFile = path.resolve(__dirname,'../../docs/releases','v' + release.version + '.md');
  const notes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile,'utf8').trim() : '';
  if (!draft) draft = await call(API + '/releases', {
    method: 'POST', headers: json,
    body: JSON.stringify({tag_name: tag, target_commitish: release.commit, name: 'NotchShare v' + release.version, ...(notes ? {body:notes} : {}), draft: true}),
  });
  if (!Number.isSafeInteger(draft.id) || draft.id < 1) throw Error('invalid_release_id');
  const endpoint = API + '/releases/' + draft.id;
  const attachments = await call(endpoint + '/assets');
  for (const [name, file] of Object.entries(release.files)) {
    const bytes = fs.readFileSync(file);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== release.expected[name]) throw Error('signed_attachment_changed');
    const digest = 'sha256:' + sha256;
    const asset = attachments.find(item => item.name === name);
    if (!asset && !draft.draft) throw Error('published_release_missing_attachment');
    const checked = asset || await call(UPLOAD + '/releases/' + draft.id + '/assets?name=' + encodeURIComponent(name), {
      method: 'POST', headers: {'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length},
      body: bytes,
    });
    if (checked.name !== name || checked.state !== 'uploaded' || checked.size !== bytes.length || checked.digest !== digest) {
      throw Error('github_release_attachment_mismatch');
    }
  }
  if (!draft.draft) return draft;
  return call(endpoint, {method: 'PATCH', headers: json, body: JSON.stringify({draft: false, prerelease: false, make_latest: 'true'})});
}

// Test harness only. Public releases use tools/public.
module.exports={releaseFiles,publish};
