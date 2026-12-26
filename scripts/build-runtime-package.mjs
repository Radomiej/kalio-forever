import { chmod, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compressClaudeAgentSdkExecutable } from './compress-claude-agent-sdk.mjs';
import { stageRuntimeTypes } from './stage-runtime-types.mjs';
import { createRuntimeArchive } from './runtime-archive.mjs';
import { copyNativeAddon } from './runtime-native-addon.mjs';
import { createRuntimeDependencies } from './runtime-dependencies.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const platformIndex = args.indexOf('--platform');
const outputIndex = args.indexOf('--output');
const runtimeIndex = args.indexOf('--runtime');
const platform = platformIndex >= 0 ? args[platformIndex + 1] : process.platform === 'win32' ? 'windows' : 'linux';
const outputRoot = resolve(root, outputIndex >= 0 ? args[outputIndex + 1] : 'release');
const runtime = runtimeIndex >= 0 ? args[runtimeIndex + 1] : 'node';

if (!['windows', 'linux'].includes(platform)) {
  throw new Error('Runtime packages support only windows and linux');
}
if (!['node', 'bun'].includes(runtime)) {
  throw new Error('Runtime packages support only node and bun runtimes');
}

const version = process.env.KALIO_RELEASE_VERSION
  ?? JSON.parse(await readFile(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).version;
const packageName = 'kalio-runtime-' + version + (runtime === 'bun' ? '-bun' : '') + '-' + platform + '-x64';
const stagingParent = join(outputRoot, '.staging');
const stageRoot = join(stagingParent, packageName);
const serverRoot = join(stageRoot, 'server');
const apiDist = join(root, 'apps', 'kalio-api', 'dist');
const webDist = join(root, 'apps', 'kalio-web', 'dist');
const bootstrapSource = join(root, 'scripts', 'runtime-server-bootstrap.mjs');
const cliSource = join(root, 'scripts', 'kalio-cli.mjs');
const lockOwnerSource = join(root, 'scripts', 'runtime-lock-owner.mjs');
const updaterSource = join(root, 'scripts', 'kalio-updater.mjs');
const updaterHelpersSource = join(root, 'scripts', 'kalio-updater-helpers.mjs');
const launcherSource = join(root, 'scripts', 'kalio-launcher.ps1');
const iconSource = join(root, 'src-tauri', 'icons', platform === 'windows' ? 'icon.ico' : '128x128.png');
const iconName = platform === 'windows' ? 'kalio.ico' : 'kalio.png';

const PRUNABLE_STAGE_ROOT_DIRECTORIES = [
  '.turbo',
  'coverage',
  'src',
  'src-tauri',
  'test',
  'tests',
  'tmp',
];

const PRUNABLE_STAGE_ROOT_FILES = [
  'desktop-server-bootstrap.mjs',
  'drizzle.config.ts',
  'eslint.config.mjs',
  'nest-cli.json',
  'tsconfig.json',
  'vitest.config.ts',
];

function run(command, commandArgs, cwd = root) {
  const currentPath = process.env.PATH ?? process.env.Path ?? '';
  const systemPath = process.platform === 'win32'
    ? 'C:\\Program Files\\nodejs;' + currentPath
    : currentPath;
  const result = spawnSync(command, commandArgs, {
    cwd,
    env: {
      ...process.env,
      PATH: systemPath,
      ...(process.platform === 'win32' ? { Path: systemPath } : {}),
    },
    shell: process.platform === 'win32' && command.endsWith('.cmd'),
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(command + ' ' + commandArgs.join(' ') + ' exited with code ' + result.status);
  }
}

async function requirePath(path, label) {
  try {
    await stat(path);
  } catch (error) {
    throw new Error(label + ' is missing at ' + path + ': ' + error.message);
  }
}

async function findFile(directory, fileName) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = join(directory, entry.name);
    if (entry.isFile() && entry.name === fileName) {
      return entryPath;
    }
    if (entry.isDirectory()) {
      const nestedPath = await findFile(entryPath, fileName);
      if (nestedPath) {
        return nestedPath;
      }
    }
  }
  return null;
}

async function ensureNativeSqliteAddon() {
  if (runtime === 'bun') {
    return;
  }
  const sourceRoot = join(root, 'apps', 'kalio-api', 'node_modules', 'better-sqlite3');
  const targetRoot = join(serverRoot, 'node_modules', 'better-sqlite3');
  const sourcePath = await findFile(sourceRoot, 'better_sqlite3.node');
  const existingTargetPath = await findFile(targetRoot, 'better_sqlite3.node');
  if (!sourcePath && !existingTargetPath) {
    throw new Error('The better-sqlite3 native addon is missing from both the workspace and runtime staging');
  }
  if (sourcePath) {
    const targetPath = join(targetRoot, 'build', 'Release', 'better_sqlite3.node');
    await mkdir(dirname(targetPath), { recursive: true });
    await copyNativeAddon(sourcePath, targetPath);
    console.log('[kalio] bundled better-sqlite3 native addon: ' + sourcePath);
  }
}

async function resolveExecutable(explicitPath, command, label) {
  if (explicitPath) {
    await requirePath(explicitPath, label);
    return explicitPath;
  }
  const locator = process.platform === 'win32' ? 'where.exe' : 'which';
  const result = spawnSync(locator, [command], { encoding: 'utf8', windowsHide: true });
  if (result.status === 0) {
    const resolvedPath = result.stdout.trim().split(/\r?\n/)[0];
    if (resolvedPath) {
      await requirePath(resolvedPath, label);
      return resolvedPath;
    }
  }
  throw new Error(`${label} was not found; set ${command === 'bun' ? 'KALIO_BUN_BINARY' : 'KALIO_NODE_BINARY'}`);
}


function getPnpm() {
  return process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
}

async function installFlatRuntimeDependencies() {
  const packageJsonPath = join(serverRoot, 'package.json');
  const manifest = JSON.parse(await readFile(packageJsonPath, 'utf8'));
  const workspace = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const installedVersions = {};
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    if (name === '@kalio/types' || (runtime === 'bun' && name === 'better-sqlite3')) continue;
    installedVersions[name] = JSON.parse(await readFile(join(root, 'apps/kalio-api/node_modules', name, 'package.json'), 'utf8')).version;
  }
  const runtimeDependencies = createRuntimeDependencies(manifest.dependencies ?? {}, installedVersions, runtime);
  await writeFile(packageJsonPath, JSON.stringify({
    name: 'kalio-runtime-server',
    version,
    private: true,
    packageManager: workspace.packageManager,
    dependencies: runtimeDependencies,
  }, null, 2) + '\n', 'utf8');
  await rm(join(serverRoot, 'node_modules'), { recursive: true, force: true });
  run(getPnpm(), [
    '--config.node-linker=hoisted',
    '--config.virtual-store-dir-max-length=40',
    '--ignore-workspace',
    '--no-lockfile',
    '--prod',
    'install',
  ], serverRoot);
}

const PRUNABLE_DIRECTORIES = new Set([
  '.bin',
  '.github',
  '.pnpm',
  '__mocks__',
  '__tests__',
  'benchmark',
  'benchmarks',
  'docs',
  'example',
  'examples',
  'test',
  'tests',
]);

function isPrunableFile(name) {
  const lowerName = name.toLowerCase();
  return lowerName.endsWith('.d.ts')
    || lowerName.endsWith('.map')
    || lowerName.endsWith('.ts')
    || lowerName.endsWith('.tsx')
    || /\.(spec|test)\.(c|m)?js$/i.test(name)
    || /^(readme|changelog|history|contributing)([-_.].*)?$/i.test(name);
}

async function pruneRuntimeArtifacts() {
  const nodeModulesRoot = join(serverRoot, 'node_modules');
  let removedFiles = 0;
  let removedDirectories = 0;

  async function visit(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    await Promise.all(entries.map(async (entry) => {
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (PRUNABLE_DIRECTORIES.has(entry.name)) {
          await rm(entryPath, { recursive: true, force: true });
          removedDirectories += 1;
          return;
        }
        await visit(entryPath);
        return;
      }
      if (entry.isFile() && isPrunableFile(entry.name)) {
        await rm(entryPath, { force: true });
        removedFiles += 1;
      }
    }));
  }

  await Promise.all(PRUNABLE_STAGE_ROOT_DIRECTORIES.map((name) => (
    rm(join(serverRoot, name), { recursive: true, force: true })
  )));
  await Promise.all(PRUNABLE_STAGE_ROOT_FILES.map((name) => (
    rm(join(serverRoot, name), { force: true })
  )));

  await rm(join(nodeModulesRoot, '@types'), { recursive: true, force: true });
  await visit(nodeModulesRoot);
  await visit(join(serverRoot, 'dist'));
  return { removedFiles, removedDirectories };
}

async function measureTree(directory) {
  let files = 0;
  let bytes = 0;

  async function visit(current) {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = join(current, entry.name);
      if (entry.isDirectory()) {
        await visit(entryPath);
        continue;
      }
      if (entry.isFile()) {
        const fileStats = await stat(entryPath);
        files += 1;
        bytes += fileStats.size;
      }
    }
  }

  await visit(directory);
  return { files, bytes };
}

async function removeUnneededOnnxRuntimeArtifacts() {
  const onnxRoot = join(serverRoot, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6');
  const platformName = process.platform === 'win32'
    ? 'win32'
    : process.platform === 'linux'
      ? 'linux'
      : process.platform === 'darwin'
        ? 'darwin'
        : null;
  const architecture = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : null;
  if (!platformName || !architecture) {
    return;
  }

  const targetRoot = join(onnxRoot, platformName, architecture);
  try {
    await stat(targetRoot);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return;
    }
    throw error;
  }

  const platformEntries = await readdir(onnxRoot, { withFileTypes: true });
  await Promise.all(platformEntries
    .filter((entry) => entry.isDirectory() && entry.name !== platformName)
    .map((entry) => rm(join(onnxRoot, entry.name), { recursive: true, force: true })));

  const architectureEntries = await readdir(join(onnxRoot, platformName), { withFileTypes: true });
  await Promise.all(architectureEntries
    .filter((entry) => entry.isDirectory() && entry.name !== architecture)
    .map((entry) => rm(join(onnxRoot, platformName, entry.name), { recursive: true, force: true })));

  if (platformName === 'linux') {
    await Promise.all([
      rm(join(targetRoot, 'libonnxruntime_providers_cuda.so'), { force: true }),
      rm(join(targetRoot, 'libonnxruntime_providers_tensorrt.so'), { force: true }),
    ]);
  }
}

async function removeUnneededOnnxRuntimeWebArtifacts() {
  // Transformers.js loads only the /webgpu entry in the Node runtime. Keep its
  // bundle and asyncify binary; the remaining browser/provider variants are not
  // reachable from the desktop server and add tens of MiB to every package.
  const onnxWebRoot = join(serverRoot, 'node_modules', 'onnxruntime-web');
  const distRoot = join(onnxWebRoot, 'dist');
  const keepDistFiles = new Set([
    'ort.webgpu.bundle.min.mjs',
    'ort.webgpu.min.js',
    'ort.webgpu.min.mjs',
    'ort-wasm-simd-threaded.asyncify.mjs',
    'ort-wasm-simd-threaded.asyncify.wasm',
  ]);

  await Promise.all([
    rm(join(onnxWebRoot, 'lib'), { recursive: true, force: true }),
    rm(join(onnxWebRoot, 'node_modules'), { recursive: true, force: true }),
  ]);

  let entries;
  try {
    entries = await readdir(distRoot, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return;
    }
    throw error;
  }

  await Promise.all(entries
    .filter((entry) => entry.isFile() && !keepDistFiles.has(entry.name))
    .map((entry) => rm(join(distRoot, entry.name), { force: true })));
}

async function removeLinuxOptionalArtifacts() {
  if (platform !== 'linux') {
    return;
  }
  const nodeModulesRoot = join(serverRoot, 'node_modules');
  const entries = await readdir(nodeModulesRoot, { withFileTypes: true });
  await Promise.all(entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('bare-'))
    .map((entry) => rm(join(nodeModulesRoot, entry.name, 'prebuilds'), { recursive: true, force: true })));
  const imgRoots = [
    join(nodeModulesRoot, '@img'),
    join(nodeModulesRoot, 'sharp', 'node_modules', '@img'),
  ];
  await Promise.all(imgRoots.map(async (imgRoot) => {
    try {
      const imageEntries = await readdir(imgRoot, { withFileTypes: true });
      await Promise.all(imageEntries
        .filter((entry) => entry.name.includes('linuxmusl'))
        .map((entry) => rm(join(imgRoot, entry.name), { recursive: true, force: true })));
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw error;
      }
    }
  }));
  await rm(
    join(nodeModulesRoot, '@anthropic-ai', 'claude-agent-sdk-linux-x64-musl'),
    { recursive: true, force: true },
  );
}

await rm(stagingParent, { recursive: true, force: true });
await mkdir(serverRoot, { recursive: true });
await mkdir(outputRoot, { recursive: true });
await requirePath(join(apiDist, 'main.js'), 'API build');
await requirePath(join(webDist, 'index.html'), 'web build');

await cp(join(root, 'apps/kalio-api/package.json'), join(serverRoot, 'package.json'));
await installFlatRuntimeDependencies();
await stageRuntimeTypes(root, serverRoot);
await removeLinuxOptionalArtifacts();
// The Claude runtime talks to the user's installed `claude` CLI. Skip the ~300 MB native binary per platform
// unless a build explicitly opts in (KALIO_BUNDLE_CLAUDE_BINARY=1).
if (process.env.KALIO_BUNDLE_CLAUDE_BINARY === '1') {
  if (platform === 'linux') await compressClaudeAgentSdkExecutable(join(serverRoot, 'node_modules', '@anthropic-ai', 'claude-agent-sdk-linux-x64'));
} else {
  const anthropicRoot = join(serverRoot, 'node_modules', '@anthropic-ai');
  const anthropicEntries = await readdir(anthropicRoot, { withFileTypes: true }).catch(() => []);
  await Promise.all(anthropicEntries
    .filter((entry) => entry.isDirectory() && /^claude-agent-sdk-(linux|darwin|win32)/.test(entry.name))
    .map((entry) => rm(join(anthropicRoot, entry.name), { recursive: true, force: true })));
}
await removeUnneededOnnxRuntimeArtifacts();
await removeUnneededOnnxRuntimeWebArtifacts();
await rm(join(serverRoot, 'dist'), { recursive: true, force: true });
await cp(apiDist, join(serverRoot, 'dist'), { recursive: true });
await ensureNativeSqliteAddon();
await cp(bootstrapSource, join(serverRoot, 'runtime-server-bootstrap.mjs'));
await cp(webDist, join(stageRoot, 'web'), { recursive: true });
await writeFile(
  join(stageRoot, 'web', 'runtime-config.js'),
  'window.__KALIO_RUNTIME_CONFIG__ = { apiUrl: window.location.origin, wsUrl: window.location.origin };\n',
  'utf8',
);
await cp(cliSource, join(stageRoot, 'bin', 'kalio-cli.mjs'));
await cp(lockOwnerSource, join(stageRoot, 'bin', 'runtime-lock-owner.mjs'));
await cp(updaterSource, join(stageRoot, 'bin', 'kalio-updater.mjs'));
await cp(updaterHelpersSource, join(stageRoot, 'bin', 'kalio-updater-helpers.mjs'));
if (platform === 'windows') {
  await cp(launcherSource, join(stageRoot, 'bin', 'kalio-launcher.ps1'));
}
await cp(iconSource, join(stageRoot, 'bin', iconName));
if (process.env.KALIO_RUNTIME_UPDATE_PUBLIC_KEY?.trim()) {
  await writeFile(
    join(stageRoot, 'bin', 'runtime-update-public-key.pem'),
    process.env.KALIO_RUNTIME_UPDATE_PUBLIC_KEY.trim() + '\n',
    'utf8',
  );
}

const runtimeName = runtime === 'bun'
  ? platform === 'windows' ? 'kalio-bun.exe' : 'kalio-bun'
  : platform === 'windows' ? 'kalio-node.exe' : 'kalio-node';
const defaultNode = platform === 'windows' ? 'C:\\Program Files\\nodejs\\node.exe' : process.execPath;
const pruneResult = await pruneRuntimeArtifacts();
const dependencyMetrics = await measureTree(join(serverRoot, 'node_modules'));
console.log(
  '[kalio] runtime dependency footprint: '
    + dependencyMetrics.files
    + ' files, '
    + Math.round(dependencyMetrics.bytes / 1024 / 1024)
    + ' MiB; pruned '
    + pruneResult.removedFiles
    + ' files and '
    + pruneResult.removedDirectories
    + ' directories',
);
const runtimeBinary = runtime === 'bun'
  ? await resolveExecutable(process.env.KALIO_BUN_BINARY, 'bun', 'bundled Bun runtime')
  : process.env.KALIO_NODE_BINARY ?? defaultNode;
await requirePath(runtimeBinary, runtime === 'bun' ? 'bundled Bun runtime' : 'bundled Node.js runtime');
await cp(runtimeBinary, join(stageRoot, 'bin', runtimeName));
if (platform === 'linux') {
  await chmod(join(stageRoot, 'bin', runtimeName), 0o755);
  await writeFile(
    join(stageRoot, 'bin', 'kalio'),
    `#!/bin/sh\nset -eu\nSCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec "$SCRIPT_DIR/${runtimeName}" "$SCRIPT_DIR/kalio-cli.mjs" "$@"\n`,
    { encoding: 'utf8', mode: 0o755 },
  );
} else {
  await writeFile(
    join(stageRoot, 'bin', 'kalio.cmd'),
    `@echo off\r\n"%~dp0${runtimeName}" "%~dp0kalio-cli.mjs" %*\r\n`,
    'utf8',
  );
}

const metadata = {
  runtime,
  name: 'Kalio Runtime',
  version,
  platform,
  architecture: 'x64',
  apiProtocolVersion: '1',
  databaseSchemaVersion: '1',
  ui: 'embedded',
  installRoot: 'Kalio',
  dataRoot: 'data',
};
await writeFile(join(stageRoot, 'runtime.json'), JSON.stringify(metadata, null, 2) + '\n', 'utf8');
for (const file of ['LICENSE', 'COMMERCIAL-LICENSE.md', 'COMMERCIAL-LICENSE-AGREEMENT-TEMPLATE.md']) {
  try {
    await cp(join(root, file), join(stageRoot, file));
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw error;
    }
  }
}

const archive = join(
  outputRoot,
  packageName + (platform === 'windows' ? '.zip' : '.tar.gz'),
);
await createRuntimeArchive({ platform, archive, stagingParent, packageName });
await rm(stagingParent, { recursive: true, force: true });
console.log('[kalio] runtime package created: ' + archive);
