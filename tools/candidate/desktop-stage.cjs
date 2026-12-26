'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { verifyFile } = require('../../ui/updater/common.cjs');

const platforms = [['win', 'win32'], ['uos', 'linux'], ['mac', 'darwin']];

// The native packer records absolute paths on the build host. Never follow
// those paths on the signing machine, even if they happen to exist here.
function stagedDesktopBuilds(directory, version, commit) {
  if (!Number.isSafeInteger(version) || version < 1 || !/^[0-9a-f]{40}$/.test(commit)) {
    throw Error('invalid_desktop_revision');
  }
  const stage = fs.realpathSync(directory);
  const builds = platforms.map(([folder, platform]) => {
    const native = path.join(stage, folder);
    if (!fs.lstatSync(native, {throwIfNoEntry:false})?.isDirectory()) throw Error('missing_native_build_' + platform);
    const description = path.join(native, 'build.json');
    const stat = fs.lstatSync(description, {throwIfNoEntry:false});
    if (!stat?.isFile() || stat.size > 65536) throw Error('invalid_build_description');
    const info = JSON.parse(fs.readFileSync(description, 'utf8'));
    if (info.version !== version) throw Error('version_mismatch');
    if (info.source_commit !== commit) throw Error('native_build_commit_mismatch');
    if (info.platform !== platform || info.arch !== 'x64' || info.ipc !== 1 || info.runtime !== '45.2.1') {
      throw Error('incompatible_desktop_build');
    }
    if (!Number.isSafeInteger(info.file_count) || info.file_count < 1 || info.file_count > 4096 ||
        !Number.isSafeInteger(info.size) || info.size < 1 || info.size > 64*1024*1024 ||
        typeof info.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(info.sha256)) throw Error('invalid_build_description');
    const archive = path.join(stage, 'application-' + platform + '-x64-v' + version + '.tar.gz');
    const file = fs.lstatSync(archive, {throwIfNoEntry:false});
    if (!file?.isFile() || file.size !== info.size) throw Error('artifact_changed');
    verifyFile(archive, info);
    return {...info, archive};
  });
  if (new Set(builds.map(b => b.sha256)).size !== platforms.length) throw Error('duplicate_desktop_archive');
  return builds;
}

module.exports = {stagedDesktopBuilds};
