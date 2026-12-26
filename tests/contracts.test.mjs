import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
test('UI renderer is isolated and has no unrestricted network or Electron import', () => {
  const main = fs.readFileSync('ui/app/main.cjs', 'utf8');
  const view = fs.readFileSync('ui/island/probe.tsx', 'utf8');
  const html = fs.readFileSync('out/ui/index.html', 'utf8');
  assert.match(main, /app\.enableSandbox\(\)/);
  assert.match(main, /sandbox: true/);
  assert.match(main, /nodeIntegration: false/);
  assert.doesNotMatch(main, /no-sandbox|disable-web-security/);
  assert.doesNotMatch(view, /from ['"]electron['"]/);
  assert.match(html, /connect-src 'none'/);
});
test('draft retains N-device roles, two identities and macOS update target', () => {
  const schema = fs.readFileSync('schema/notchshare.proto', 'utf8');
  for (const token of ['CONTROLLER', 'FULL', 'MACOS', 'IdentityScope', 'MACHINE', 'sequence', 'UpdateTarget']) assert.ok(schema.includes(token));
});
