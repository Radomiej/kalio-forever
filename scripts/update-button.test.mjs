import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

// The real updater against an installed copy that runs, started the way the server does it after "Update and restart".
const RUNNING_KALIO = `
import { spawn } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [home, updater, ...args] = process.argv.slice(2);
const lock = join(home, '.runtime.lock');
writeFileSync(lock, JSON.stringify({ pid: process.pid }));
process.once('SIGTERM', () => { rmSync(lock); process.exit(0); });
setInterval(() => {}, 1000);
spawn(process.execPath, [updater, ...args], { detached: true, stdio: 'ignore' }).unref();
`;

async function waitUntil(check, what) {
  for (let i = 0; i < 100; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting until ${what}`);
}

async function install(t, { brokenChecksum = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kalio-update-button-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const bin = join(home, 'app/versions/1.0.0/bin');
  mkdirSync(bin, { recursive: true });
  try { linkSync(process.execPath, join(bin, 'kalio-node')); } catch { copyFileSync(process.execPath, join(bin, 'kalio-node')); }
  for (const file of ['kalio-updater.mjs', 'kalio-updater-helpers.mjs']) copyFileSync(new URL(file, import.meta.url), join(bin, file));
  writeFileSync(join(bin, 'kalio-cli.mjs'), RUNNING_KALIO);
  writeFileSync(join(home, 'current.json'), JSON.stringify({ version: '1.0.0', runtime: 'node', platform: 'linux', architecture: 'x64' }));

  mkdirSync(join(root, 'new-runtime/bin'), { recursive: true });
  writeFileSync(join(root, 'new-runtime/runtime.json'), JSON.stringify({ version: '1.2.3', runtime: 'node', platform: 'linux', architecture: 'x64' }));
  const name = 'kalio-runtime-1.2.3-linux-x64.tar.gz';
  assert.equal(spawnSync('tar', ['-czf', join(root, name), '-C', root, 'new-runtime']).status, 0);
  const bytes = readFileSync(join(root, name));
  const sha256 = createHash('sha256').update(brokenChecksum ? 'other' : bytes).digest('hex');
  const payload = Buffer.from(JSON.stringify({ schema: 1, tag: 'v1.2.3', version: '1.2.3', assets: [{ name, platform: 'linux', architecture: 'x64', runtime: 'node', sha256, size: bytes.length }] })).toString('base64');
  const server = createServer((req, res) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    if (req.url === '/archive') return res.end(bytes);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/manifest') return res.end(JSON.stringify({ schema: 1, payload }));
    res.end(JSON.stringify({ tag_name: 'v1.2.3', assets: [{ name: 'kalio-runtime-manifest.json', browser_download_url: `${origin}/manifest` }, { name, browser_download_url: `${origin}/archive` }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });

  const kalio = spawn(join(bin, 'kalio-node'), [join(bin, 'kalio-cli.mjs'), home, join(bin, 'kalio-updater.mjs'), '--relaunch', '--force',
    '--home', home, '--api-url', `http://127.0.0.1:${server.address().port}/release`, '--no-launch', '--allow-unsigned'], { stdio: 'ignore' });
  t.after(() => { kalio.kill('SIGKILL'); });
  const failure = join(home, 'logs/last-update-error.json');
  return { home, kalio, failure, version: () => JSON.parse(readFileSync(join(home, 'current.json'), 'utf8')).version };
}

const options = { skip: process.platform !== 'linux', timeout: 30_000 };

test('the update button stops the running Kalio and installs the new version', options, async (t) => {
  const f = await install(t);
  await waitUntil(() => f.version() === '1.2.3', 'the new version is active');
  assert.equal(f.kalio.exitCode ?? (await once(f.kalio, 'exit'))[0], 0);
  await waitUntil(() => !existsSync(join(f.home, '.update.lock')), 'the updater is done');
  assert.equal(existsSync(f.failure), false);
});

test('a failed update leaves Kalio running and saves the reason for the page', options, async (t) => {
  const f = await install(t, { brokenChecksum: true });
  await waitUntil(() => existsSync(f.failure) && readFileSync(f.failure, 'utf8').endsWith('\n'), 'the reason is saved');
  assert.match(JSON.parse(readFileSync(f.failure, 'utf8')).message, /SHA-256 mismatch/);
  assert.match(readFileSync(join(f.home, 'logs/updater.log'), 'utf8'), /Update failed: Runtime SHA-256 mismatch/);
  assert.equal(f.version(), '1.0.0');
  assert.equal(f.kalio.exitCode, null);
});
