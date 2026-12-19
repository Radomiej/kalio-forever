// Blender modeler/judge harness driver (docs/spec/blender-render-tool.md §6).
// Runs ONLY against the managed QA stack (scripts/stack-manager.mjs); auto-approves only blender_render
// confirmations of the run it started, at most 3 per modeler visit. Keys come from env `ant` / `openai`.
//
// Usage:
//   node scripts/blender-harness/run-harness.mjs --modeler anthropic:claude-haiku-4-5 --judge openai:gpt-5.4-mini \
//     --objects stool,rocket [--budget 8] [--timeout-min 20] [--run-budget 3] [--schema object|character] [--signoff provider:model]
//   --schema character runs the specialist team of spec §12 on --objects elf-character.
//   --lang sand3d --sand3d-docs <dir with api.md, guidelines.md>: the modeler writes sand3d (T-55); stack needs KALIO_BLENDER_PYTHONPATH.
//   --max-visits <n>: modeler/judge round limit (default 4).
//   --draft <file>: a draft program (e.g. from Dust) the modeler starts from. references/<object>.camera.json adds a camera.
import { createRequire } from 'node:module';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { approvalKey, assertQaStack, decideConfirmation } from './approval-policy.mjs';
import { harnessSchema, JUDGE_TOOLS, MODELER_TOOLS } from './harness-schema.mjs';
import { characterPersonas, characterSchema, CHARACTER_LIMITS } from './character-schema.mjs';
import { JUDGE_PROMPT, MODELER_PROMPT, SIGNOFF_PROMPT, taskPrompt } from './prompts.mjs';
import { sand3dModelerPrompt, taskExtras } from './sand3d-prompt.mjs';
import { appendLedger, readLedger } from './ledger.mjs';
import { priceOf, sumUsage } from './pricing.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const { io } = createRequire(join(repoRoot, 'apps/e2e/package.json'))('socket.io-client');
const outRoot = join(repoRoot, 'outputs/blender-harness');
const ledgerPath = join(outRoot, 'spend.json');

// Hard abort on the shared ledger: the user raised the live budget to $45.5 (+$6 for cat + unicorn, +$2 for the T-77 cache diagnosis run, +$1 for the D-78 append-only proof run, 2026-12-19).
const RUN_ABORT_USD = 45.5;
const HARNESS_MAX_OUTPUT_TOKENS = 32000;

function args() {
  const out = { budget: 8, timeoutMin: 20, objects: ['stool'], schema: 'object', runBudget: Infinity };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) {
    const [key, value] = [argv[i].replace(/^--/, ''), argv[i + 1]];
    if (key === 'objects') out.objects = value.split(',');
    else if (key === 'budget') out.budget = Number(value);
    else if (key === 'timeout-min') out.timeoutMin = Number(value);
    else if (key === 'run-budget') out.runBudget = Number(value);
    else out[key] = value;
  }
  for (const role of ['modeler', 'judge', 'signoff']) {
    if (role === 'signoff' && out.signoff === undefined) continue; // optional final judge (T-63)
    const [provider, model] = String(out[role] ?? '').split(':');
    if (!provider || !model) throw new Error(`--${role} provider:model is required`);
    out[role] = { provider, model };
  }
  return out;
}

const KEY_ENV = { anthropic: 'ant', openai: 'openai' };

async function api(origin, method, path, body) {
  const res = await fetch(`${origin}/api${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
}

async function ensureProfile(origin, { provider, model }) {
  const name = `blender-harness-${provider}`;
  const existing = (await api(origin, 'GET', '/credentials')).find((c) => c.name === name);
  const apiKey = process.env[KEY_ENV[provider]];
  if (!existing && !apiKey) throw new Error(`env ${KEY_ENV[provider]} is not set`);
  const credential = existing ?? await api(origin, 'POST', '/credentials', { name, provider, apiKey, model });
  return api(origin, 'POST', '/runtime/profiles/direct/resolve', { credentialId: credential.id, model });
}

async function ensurePersona(origin, name, systemPrompt, profile, tools) {
  const body = { name, systemPrompt, model: profile.model, executionProfileId: profile.id, allowedTools: tools, mcpPolicy: 'deny_all' };
  const existing = (await api(origin, 'GET', '/personas')).find((p) => p.name === name);
  return existing ? api(origin, 'PUT', `/personas/${existing.id}`, body) : api(origin, 'POST', '/personas', body);
}

/** Text files (a draft program) go through upload-text; it writes to the given path and returns it. */
async function uploadDraft(origin, sessionId, file) {
  const name = `draft-${file.split('/').at(-1)}`;
  const form = new FormData();
  form.append('file', new Blob([readFileSync(file)], { type: 'text/plain' }), name);
  form.append('filePath', name);
  const res = await fetch(`${origin}/api/sessions/${sessionId}/vfs/upload-text`, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`draft upload -> ${res.status}`);
  return (await res.json()).path;
}

async function uploadReference(origin, sessionId, object) {
  const form = new FormData();
  form.append('file', new Blob([readFileSync(join(here, 'references', `${object}.png`))], { type: 'image/png' }), `${object}.png`);
  const res = await fetch(`${origin}/api/sessions/${sessionId}/vfs/upload`, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`reference upload -> ${res.status}`);
  return (await res.json()).path;
}

async function runUsage(origin, run, models) {
  const usage = {};
  const sessions = { root: run.rootSessionId, ...(run.branchSessionIds ?? {}) };
  for (const [slot, sessionId] of Object.entries(sessions)) {
    if (!sessionId) continue;
    const rows = await api(origin, 'GET', `/audit-log?sessionId=${encodeURIComponent(sessionId)}&type=llm_response&limit=2000`);
    const model = models[slot] ?? models.judge;
    const total = sumUsage(Array.isArray(rows) ? rows : rows.items ?? []);
    usage[slot] = { model, ...total, usd: priceOf(model, total) };
  }
  return usage;
}



/** Approves blender_render confirmations of this run only; everything else is left pending and reported. */
function watchConfirmations(origin, run, log) {
  const state = { sessionIds: new Set([run.rootSessionId, ...Object.values(run.branchSessionIds ?? {})]), visitIndex: 0, approvals: new Map() };
  const seen = new Set();
  const pending = [];
  const socket = io(origin, { transports: ['websocket'] });
  socket.on('connect', () => socket.emit('session:identify', { sessionId: run.rootSessionId }));
  socket.on('tool:confirmation_required', (request) => {
    if (seen.has(request.requestId)) return;
    seen.add(request.requestId);
    if (request.sessionId?.startsWith(`arch-${run.id}-`)) state.sessionIds.add(request.sessionId);
    const decision = decideConfirmation({ type: 'tool_confirmation', ...request }, state);
    log(`confirmation ${request.toolName} in ${request.sessionId}: ${decision.action}`);
    if (decision.action === 'approve') {
      const key = approvalKey(request.sessionId, state.visitIndex);
      state.approvals.set(key, (state.approvals.get(key) ?? 0) + 1);
      socket.emit('tool:confirm', { requestId: request.requestId, sessionId: request.sessionId });
    } else if (decision.action === 'deny') {
      socket.emit('tool:cancel', { requestId: request.requestId, sessionId: request.sessionId, message: decision.message });
    } else {
      pending.push({ toolName: request.toolName, sessionId: request.sessionId });
    }
  });
  return { state, pending, close: () => socket.close() };
}

async function runOne(origin, opts, personas, profiles, object, spentBefore) {
  if (opts.attach) {
    // --attach <runId>: resume watching a run whose driver died (budget guard + render approvals), never start one.
    const run = await api(origin, 'GET', `/architecture-runs/${opts.attach}`);
    return watchRun(origin, opts, run, { roleSlots: Object.keys(run.branchSessionIds ?? {}).map((id) => ({ id })) }, object, spentBefore);
  }
  const description = readFileSync(join(here, 'references', `${object}.txt`), 'utf8').trim();
  const staging = await api(origin, 'POST', '/sessions', { personaId: personas.judge.id, title: `blender-harness refs ${object}` });
  const uploaded = await uploadReference(origin, staging.id, object);
  const referencePath = `refs/${uploaded}`;
  const draft = opts.draft ? await uploadDraft(origin, staging.id, resolve(opts.draft)) : null;
  const cameraFile = join(here, 'references', `${object}.camera.json`);
  const camera = existsSync(cameraFile) ? JSON.parse(readFileSync(cameraFile, 'utf8')) : null;
  const character = opts.schema === 'character';
  const schema = character
    ? characterSchema(Object.fromEntries(Object.entries(personas).map(([key, p]) => [key, p.id])))
    : harnessSchema({ modelerPersonaId: personas.modeler.id, judgePersonaId: personas.judge.id, signoffPersonaId: personas.signoff?.id });
  // --max-visits raises the modeler/judge round limit (default 4); steps scale with it.
  const visits = Number(opts['max-visits'] ?? 4);
  const limits = character ? CHARACTER_LIMITS : { maxArchitectureNodeVisits: visits, maxArchitectureSteps: visits * 3 };
  let run = await api(origin, 'POST', '/architecture-runs/async', {
    schemaId: 'deep-five-minds', executionMode: 'subagent_execution', schema, prompt: taskPrompt(object, description, referencePath) + taskExtras(camera, draft ? `refs/${draft}` : null),
    executionProfileId: profiles.judge.id,
    context: {
      hydrateFromSessionId: staging.id, hydrateTargetPrefix: 'refs', hydrateFilePaths: draft ? [uploaded, draft] : [uploaded],
      ...limits,
    },
  });
  return watchRun(origin, opts, run, schema, object, spentBefore);
}

async function watchRun(origin, opts, run, schema, object, spentBefore) {
  const outDir = join(outRoot, run.id);
  mkdirSync(outDir, { recursive: true });
  const logLines = [];
  const log = (line) => { const entry = `${new Date().toISOString()} ${line}`; logLines.push(entry); console.log(`[${object}] ${line}`); };
  log(`run ${run.id} started (${opts.modeler.model} modeler, ${opts.judge.model} judge${opts.signoff ? `, ${opts.signoff.model} sign-off` : ''})`);
  const watcher = watchConfirmations(origin, run, log);
  // Usage is priced per slot: judge-side slots use the judge model, every other slot the modeler model.
  const models = { root: opts.judge.model, judge: opts.judge.model, finalizer: opts.judge.model };
  if (opts.signoff) models.signoff = opts.signoff.model;
  for (const slotId of schema.roleSlots.map((s) => s.id)) models[slotId] ??= opts.modeler.model;
  const deadline = Date.now() + opts.timeoutMin * 60_000;
  try {
    while (!['completed', 'failed', 'cancelled'].includes(run.status)) {
      await new Promise((r) => setTimeout(r, 5000));
      run = await api(origin, 'GET', `/architecture-runs/${run.id}`);
      for (const id of Object.values(run.branchSessionIds ?? {})) watcher.state.sessionIds.add(id);
      const events = await api(origin, 'GET', `/architecture-runs/${run.id}/events`);
      watcher.state.visitIndex = events.filter((e) => e.nodeId === 'judge' && e.type === 'node_completed').length;
      const usage = await runUsage(origin, run, models);
      const usd = Object.values(usage).reduce((sum, u) => sum + u.usd, 0);
      if (spentBefore + usd > RUN_ABORT_USD || usd > opts.runBudget || Date.now() > deadline) {
        log(`stopping run: run ${usd.toFixed(2)} USD (cap ${opts.runBudget}), total ${(spentBefore + usd).toFixed(2)} USD, or timeout`);
        await api(origin, 'POST', `/architecture-runs/${run.id}/stop`, {});
        break;
      }
    }
  } finally {
    watcher.close();
  }
  run = await api(origin, 'GET', `/architecture-runs/${run.id}`);
  const usage = await runUsage(origin, run, models);
  const chat = await api(origin, 'GET', `/architecture-runs/${run.id}/chat`);
  const verdicts = chat.messages.filter((m) => m.roleSlotId === 'judge').map((m) => m.content);
  const files = await api(origin, 'GET', `/sessions/${run.rootSessionId}/vfs`);
  writeFileSync(join(outDir, 'chat.json'), JSON.stringify(chat, null, 2));
  writeFileSync(join(outDir, 'run.json'), JSON.stringify({ run, usage, pendingLeft: watcher.pending, files }, null, 2));
  writeFileSync(join(outDir, 'log.txt'), logLines.join('\n'));
  copyRenders(run.rootSessionId, outDir);
  return { object, runId: run.id, status: run.status, usage, verdicts, pendingLeft: watcher.pending, outDir };
}

/** Copies render grids from the QA workspace (the stack's workspaceRoot) for the report. */
function copyRenders(rootSessionId, outDir) {
  const state = JSON.parse(readFileSync(join(repoRoot, '.tmp/qa-stack/qa-stack-state.json'), 'utf8'));
  const renders = join(state.workspaceRoot, 'sessions', rootSessionId, 'files', 'renders');
  if (!existsSync(renders)) return;
  for (const name of readdirSync(renders)) {
    const grid = join(renders, name, 'views.png');
    if (existsSync(grid)) copyFileSync(grid, join(outDir, `${name}.views.png`));
  }
}

async function main() {
  const opts = args();
  const stackState = JSON.parse(readFileSync(join(repoRoot, '.tmp/qa-stack/qa-stack-state.json'), 'utf8'));
  const origin = assertQaStack(stackState);
  await api(origin, 'GET', '/health');
  // The app default (4096 output tokens) cannot hold thinking plus a full part script; harness runs need room (T-48).
  await api(origin, 'PUT', '/credentials/settings/generation', { maxTokens: HARNESS_MAX_OUTPUT_TOKENS });
  mkdirSync(outRoot, { recursive: true });
  let ledger = readLedger(ledgerPath);
  if (ledger.totalUsd >= opts.budget) throw new Error(`Budget reached: ${ledger.totalUsd.toFixed(2)} USD >= ${opts.budget}`);

  const profiles = { modeler: await ensureProfile(origin, opts.modeler), judge: await ensureProfile(origin, opts.judge) };
  const tag = `${opts.modeler.model}/${opts.judge.model}`;
  const personas = {};
  if (opts.schema === 'character') {
    for (const [key, spec] of Object.entries(characterPersonas())) {
      personas[key] = await ensurePersona(origin, `Blender ${spec.label} (${tag})`, spec.prompt, profiles[spec.profile], spec.tools);
    }
  } else {
    const sand3d = opts.lang === 'sand3d';
    const modelerPrompt = sand3d ? sand3dModelerPrompt(opts['sand3d-docs']) : MODELER_PROMPT;
    personas.modeler = await ensurePersona(origin, `Blender Modeler${sand3d ? ' sand3d' : ''} (${tag})`, modelerPrompt, profiles.modeler, MODELER_TOOLS);
    personas.judge = await ensurePersona(origin, `Blender Judge (${tag})`, JUDGE_PROMPT, profiles.judge, JUDGE_TOOLS);
    if (opts.signoff) {
      // Kalio's provider timeout (default 120 s) covers the whole stream; a Fable sign-off turn
      // with long thinking ran past it twice in R12. Raise it on this isolated QA stack only.
      await api(origin, 'PUT', '/credentials/settings/tool-timeouts', { providerRequestTimeoutMs: 600_000 });
      const profile = await ensureProfile(origin, opts.signoff);
      personas.signoff = await ensurePersona(origin, `Blender Sign-off Judge (${opts.signoff.model})`, SIGNOFF_PROMPT, profile, JUDGE_TOOLS);
    }
  }

  for (const object of opts.objects) {
    ledger = readLedger(ledgerPath);
    if (ledger.totalUsd >= opts.budget) { console.log(`Budget reached (${ledger.totalUsd.toFixed(2)} USD); skipping ${object}`); break; }
    const result = await runOne(origin, opts, personas, profiles, object, ledger.totalUsd);
    const usd = Object.values(result.usage).reduce((sum, u) => sum + u.usd, 0);
    appendLedger(ledgerPath, { runId: result.runId, object, pair: tag, status: result.status, usd });
    ledger = readLedger(ledgerPath);
    appendFileSync(join(outRoot, 'report.md'), [
      `## ${object} — ${tag} — ${result.status}`,
      `Run \`${result.runId}\`, cost ≈ $${usd.toFixed(3)} (OpenAI price is an assumed upper bound), outputs \`${result.outDir}\``,
      `Pending confirmations left untouched: ${result.pendingLeft.length}`,
      ...result.verdicts.map((v, i) => `- judge visit ${i + 1}: ${v.replace(/\s+/g, ' ').slice(0, 600)}`),
      '',
    ].join('\n'));
    console.log(`[${object}] ${result.status}, ≈$${usd.toFixed(3)}; ledger total ≈$${ledger.totalUsd.toFixed(2)}`);
  }
}

main().catch((error) => { console.error(error.message); process.exit(1); });
