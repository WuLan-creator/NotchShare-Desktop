'use strict';
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const execute = require('node:util').promisify(execFile);

// UOS eagle/main x11vnc 0.9.13.3-1+dde amd64. Ship the package notices with the executable.
const digest = '7f7836509ca096368deeaa52ef278b4ab1014b4c75a3f33e2f148297d4028642';
const component = 'engines/x11vnc/usr/bin/x11vnc';
const python = '/usr/bin/python3';
const options = [
  '-norc', '-inetd', '-q', '-nopw', '-once', '-noipv4', '-noipv6', '-no6',
  '-safer', '-noremote', '-novncconnect', '-nocmds', '-nolookup', '-notightfilexfer',
  '-input', 'KMB', '-nosel', '-noclipboard', '-noshm',
];

// Node doesn't expose SO_PEERCRED. The isolated interpreter checks the accepted
// socket (fd 4), then replaces itself with the pinned binary (fd 5). Its inetd
// stdio uses one anonymous duplex socket (fd 3) so JS can observe disconnects.
const launch = `
import os, socket, struct, sys
with socket.socket(fileno=4) as peer:
    pid, uid, _ = struct.unpack('iII', peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    if pid != int(sys.argv[1]) or uid != os.getuid():
        sys.exit(1)
os.dup2(3, 0)
os.dup2(3, 1)
os.close(3)
os.set_inheritable(5, False)
os.execve(5, ['x11vnc'] + sys.argv[2:], os.environ)
`;

function privateFile(file) {
  const s = fs.lstatSync(file);
  return s.isFile() && s.uid === process.getuid() && !(s.mode & 0o077) && s.size > 0;
}

function session() {
  const { DISPLAY, XDG_SESSION_TYPE, WAYLAND_DISPLAY } = process.env;
  if (XDG_SESSION_TYPE !== 'x11' || WAYLAND_DISPLAY || !/^:\d{1,5}(\.\d{1,2})?$/.test(DISPLAY || '')) return;
  const XAUTHORITY = process.env.XAUTHORITY || path.join(os.homedir(), '.Xauthority');
  if (!path.isAbsolute(XAUTHORITY) || !privateFile(XAUTHORITY)) return;
  return { DISPLAY, XAUTHORITY, HOME: os.homedir(), PATH: '/usr/bin:/bin', LC_ALL: 'C' };
}

async function authenticated(env) {
  const opts = { env, cwd: '/', timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 512 * 1024 };
  const { stdout } = await execute('/usr/bin/xauth', ['-i', '-f', env.XAUTHORITY, 'list', env.DISPLAY], opts);
  if (!/\sMIT-MAGIC-COOKIE-1\s+[a-f0-9]{32}\s*$/im.test(stdout)) return false;
  const probe = await execute('/usr/bin/xdpyinfo', ['-display', env.DISPLAY], opts);
  return /^\s+XTEST\s*$/m.test(probe.stdout);
}

function approvedBinary(directory) {
  const release = path.resolve(__dirname, '../..');
  const installed = path.basename(path.dirname(release)) === 'releases';
  const root = installed || fs.existsSync(path.join(release, component))
    ? release : process.env.NOTCH_INSTALL_ROOT || directory;
  if (!path.isAbsolute(root)) return;
  // The public installer relies on UOS's signed system package. Keep the old
  // checksum mandatory for bundled copies and never search PATH or a user folder.
  const system = require('./public-channel.cjs').isPublic();
  const file = system ? '/usr/bin/x11vnc' : path.join(root, component);
  if (!fs.existsSync(file) || fs.realpathSync(file) !== file) return;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.mode & 0o6022 || ![0, process.getuid()].includes(stat.uid) ||
        stat.size > 8 * 1024 * 1024 || stat.size < 1 ||
        (system ? stat.uid !== 0 : createHash('sha256').update(fs.readFileSync(fd)).digest('hex') !== digest)) {
      throw Error('remote_engine_invalid');
    }
    fs.accessSync(file, fs.constants.X_OK);
    return fd;
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

class DesktopHost {
  constructor({ directory, core }) {
    this.directory = directory;
    this.core = core;
    this.ready = false;
    this.closed = false;
    this.onExit = () => { void this.close(); };
  }

  initialize() {
    if (this.closed) return Promise.resolve(false);
    return this.starting ??= this.start();
  }

  async reclaimSocket() {
    const file = path.join(this.directory, 'desktop.sock');
    const stat = () => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    const owned = s => s?.isSocket() && s.uid === BigInt(process.getuid()) && (s.mode & 0o7777n) === 0o600n;
    const before = stat();
    if (!before) return true;
    if (!owned(before)) return false;
    const refused = await new Promise(resolve => {
      const probe = net.createConnection(file);
      const finish = result => { probe.destroy(); resolve(result); };
      probe.once('connect', () => finish(false));
      probe.once('error', error => finish(error.code === 'ECONNREFUSED'));
      probe.setTimeout(500, () => finish(false));
    });
    if (!refused || this.closed) return false;
    const after = stat();
    if (!owned(after) || before.dev !== after.dev || before.ino !== after.ino ||
        before.ctimeNs !== after.ctimeNs) return false;
    fs.unlinkSync(file);
    return true;
  }

  async start() {
    if (process.platform !== 'linux' || process.arch !== 'x64' || process.getuid() === 0 ||
        !Number.isInteger(this.core.child?.pid) || this.core.child.pid <= 0) return false;
    try {
      this.env = session();
      if (!this.env || !path.isAbsolute(this.directory) || fs.realpathSync(this.directory) !== this.directory) return false;
      const dir = fs.statSync(this.directory);
      if (!dir.isDirectory() || dir.uid !== process.getuid() || dir.mode & 0o077) return false;
      this.socketPath = path.join(this.directory, 'desktop.sock');
      if (Buffer.byteLength(this.socketPath) >= 108) return false;
      this.fd = approvedBinary(this.directory);
      if (this.fd === undefined) return false;
      fs.accessSync(python, fs.constants.X_OK);
      if (!await authenticated(this.env) || this.closed) return false;
      this.core.child.once('exit', this.onExit);
      if (this.core.child.exitCode != null || this.core.child.signalCode != null) return false;
      if (!await this.reclaimSocket() || this.closed) return false;
      // Publish atomically at 0600. A competing listener wins without being overwritten.
      const temp = path.join(this.directory, '.' + randomBytes(5).toString('hex'));
      this.server = net.createServer({ pauseOnConnect: true }, client => this.accept(client));
      this.server.on('error', () => { if (this.ready) this.onExit(); });
      this.server.listen(temp);
      await once(this.server, 'listening');
      fs.chmodSync(temp, 0o600);
      const inode = fs.lstatSync(temp);
      fs.linkSync(temp, this.socketPath);
      this.inode = inode;
      fs.unlinkSync(temp);
      if (this.closed) return false;
      this.advertised = true;
      await this.core.call('remote_desktop_host', { ready: true });
      this.ready = !this.closed;
      return this.ready;
    } catch {
      // Missing/old components, unavailable X sessions and old cores disable hosting only.
      return false;
    } finally {
      if (!this.ready) await this.release();
    }
  }

  accept(client) {
    client.on('error', () => client.destroy());
    if (!this.ready || this.closed || this.active) return client.destroy();
    let child;
    try {
      if (!privateFile(this.env.XAUTHORITY)) return client.destroy();
      child = spawn(python, ['-I', '-S', '-c', launch, String(this.core.child.pid), ...options,
        '-display', this.env.DISPLAY, '-auth', this.env.XAUTHORITY], {
        cwd: '/', env: this.env, stdio: ['ignore', 'ignore', 'ignore', 'pipe', client, this.fd],
      });
    } catch { return client.destroy(); }
    const pipe = child.stdio[3];
    let timer;
    const stop = () => {
      client.destroy();
      pipe?.destroy();
      if (!timer && child.pid && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        timer = setTimeout(() => child.kill('SIGKILL'), 1000);
        timer.unref();
      }
    };
    const ended = new Promise(resolve => child.once('close', () => {
      clearTimeout(timer);
      client.destroy();
      if (this.active?.child === child) this.active = null;
      resolve();
    }));
    this.active = { child, stop, ended };
    child.once('error', stop);
    client.once('end', stop);
    client.once('close', stop);
    pipe.on('error', stop);
    client.pipe(pipe).pipe(client);
  }

  async release() {
    this.ready = false;
    this.core.child?.removeListener('exit', this.onExit);
    const active = this.active;
    active?.stop();
    if (this.server?.listening) this.server.close();
    if (this.inode) {
      const current = fs.lstatSync(this.socketPath, { throwIfNoEntry: false });
      if (current?.dev === this.inode.dev && current.ino === this.inode.ino) fs.unlinkSync(this.socketPath);
      this.inode = null;
    }
    if (this.fd !== undefined) { fs.closeSync(this.fd); this.fd = undefined; }
    if (this.advertised) {
      this.advertised = false;
      try { await this.core.call('remote_desktop_host', { ready: false }); } catch {}
    }
    await active?.ended;
  }

  close() {
    this.closed = true;
    return this.closing ??= Promise.resolve(this.starting).then(() => this.release());
  }
}

module.exports = { DesktopHost };
