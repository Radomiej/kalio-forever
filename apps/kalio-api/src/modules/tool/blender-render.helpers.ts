import { join } from 'node:path';

/** Rules for the blender_render tool; contract in docs/spec/blender-render-tool.md. */
export const BLENDER_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const BLENDER_MAX_CODE_CHARS = 100_000;
export const BLENDER_TIMEOUT_RANGE = { min: 10, max: 300, default: 120 } as const;
export const BLENDER_MAX_WAITING = 4;
export const BLENDER_LOG_TAIL_CHARS = 4000;
export const BLENDER_SINGLE_VIEWS = ['view_front.png', 'view_right.png', 'view_top.png', 'view_iso.png'] as const;
export const BLENDER_OUTPUT_FILES = ['views.png', ...BLENDER_SINGLE_VIEWS, 'model.glb', 'facts.json'] as const;
export const BLENDER_INSTALL_HINT = 'Blender is not installed. Install Blender 4.x and put it on PATH or set KALIO_BLENDER_PATH.';
export const BLENDER_BUSY_ERROR = 'Blender renderer is busy; try again shortly.';

/** Dist and src share the layout: modules/tool/ -> ../../assets/blender. */
export function blenderWrapperPath(dir: string = __dirname): string {
  return join(dir, '../../assets/blender/render_views.py');
}

export type BlenderFacts = Record<string, unknown> & { ok: boolean };

export interface BlenderRenderResult {
  ok: boolean;
  name: string;
  script: string;
  outDir: string;
  views: string | null;
  singleViews: string[];
  glb: string | null;
  facts: BlenderFacts | null;
  error: string | null;
  logTail: string;
  codeSha256: string;
  queueMs: number;
  durationMs: number;
}

export const BLENDER_CAMERA_RANGE = { azimuth: 180, elevationMin: -10, elevationMax: 80 } as const;

/** Camera for the 3/4 tile: azimuth 0 = straight at the front (-Y), positive turns toward the right (+X). */
export interface BlenderCamera { azimuthDeg: number; elevationDeg: number }

export interface BlenderRenderArgs { name: string; code: string; timeoutSec: number; camera?: BlenderCamera }

function parseCamera(value: unknown): BlenderCamera {
  const { azimuth, elevationMin, elevationMax } = BLENDER_CAMERA_RANGE;
  const cam = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const az = cam['azimuthDeg'];
  const el = cam['elevationDeg'];
  if (typeof az !== 'number' || !Number.isFinite(az) || Math.abs(az) > azimuth
    || typeof el !== 'number' || !Number.isFinite(el) || el < elevationMin || el > elevationMax) {
    throw new Error(`Invalid camera: give azimuthDeg (-${azimuth}..${azimuth}) and elevationDeg (${elevationMin}..${elevationMax}).`);
  }
  return { azimuthDeg: az, elevationDeg: el };
}

/** Thrown (not returned) for invalid input: these are tool failures, not modelling mistakes. */
export function parseBlenderRenderArgs(args: Record<string, unknown>): BlenderRenderArgs {
  const { name, code } = args;
  const timeoutSec = args['timeoutSec'] ?? BLENDER_TIMEOUT_RANGE.default;
  if (typeof name !== 'string' || !BLENDER_NAME_PATTERN.test(name)) {
    throw new Error('Invalid name: use 1-40 characters a-z, 0-9, "_" or "-", starting with a letter or digit.');
  }
  if (typeof code !== 'string' || code.length < 1 || code.length > BLENDER_MAX_CODE_CHARS) {
    throw new Error(`Invalid code: provide the full bpy script (1-${BLENDER_MAX_CODE_CHARS} characters).`);
  }
  if (typeof timeoutSec !== 'number' || !Number.isInteger(timeoutSec)
    || timeoutSec < BLENDER_TIMEOUT_RANGE.min || timeoutSec > BLENDER_TIMEOUT_RANGE.max) {
    throw new Error(`Invalid timeoutSec: use an integer from ${BLENDER_TIMEOUT_RANGE.min} to ${BLENDER_TIMEOUT_RANGE.max}.`);
  }
  return args['camera'] === undefined ? { name, code, timeoutSec } : { name, code, timeoutSec, camera: parseCamera(args['camera']) };
}

const POSIX_ENV_KEYS = ['PATH', 'LANG', 'LC_ALL', 'TZ'] as const;
const WINDOWS_ENV_KEYS = ['SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT'] as const;

/** Allow-list only: provider keys and other secrets never reach the model script. */
export function buildBlenderEnv(source: NodeJS.ProcessEnv, tempDir: string, platform: NodeJS.Platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const keys: readonly string[] = platform === 'win32' ? [...POSIX_ENV_KEYS, ...WINDOWS_ENV_KEYS] : POSIX_ENV_KEYS;
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  for (const key of ['HOME', 'TMPDIR', 'TEMP', 'TMP']) env[key] = tempDir;
  if (platform === 'win32') {
    for (const key of ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) env[key] = tempDir;
  }
  return env;
}

export interface BlenderOutcomeInput {
  timedOut: boolean;
  timeoutSec: number;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  factsText: string | null;
  existing: ReadonlySet<string>;
  outDir: string;
}

export type BlenderOutcome = Pick<BlenderRenderResult, 'ok' | 'views' | 'singleViews' | 'glb' | 'facts' | 'error'>;

function parseFacts(text: string | null): BlenderFacts | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof (parsed as { ok?: unknown }).ok === 'boolean') {
      return parsed as BlenderFacts;
    }
    return null;
  } catch {
    // Unparsable facts are classified as an incomplete result (row 4), not thrown.
    return null;
  }
}

/** Classification rows are checked in order; the first match wins (spec §3). */
export function classifyBlenderOutcome(input: BlenderOutcomeInput): BlenderOutcome {
  const facts = parseFacts(input.factsText);
  const file = (name: string) => (input.existing.has(name) ? `${input.outDir}/${name}` : null);
  const files = {
    views: file('views.png'),
    singleViews: BLENDER_SINGLE_VIEWS.filter((name) => input.existing.has(name)).map((name) => `${input.outDir}/${name}`),
    glb: file('model.glb'),
    facts,
  };
  if (input.timedOut) return { ok: false, ...files, error: `Render timed out after ${input.timeoutSec}s.` };
  if (facts && !facts.ok) {
    const error = typeof facts['error'] === 'string' ? facts['error'] : 'The model script failed.';
    return { ok: false, ...files, error };
  }
  if (input.exitCode === 0 && facts?.ok && files.views) return { ok: true, ...files, error: null };
  const exit = input.signal ?? String(input.exitCode);
  return { ok: false, ...files, error: `Blender failed (exit ${exit}) without a complete result; see logTail.` };
}

export function appendLogTail(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length > BLENDER_LOG_TAIL_CHARS ? next.slice(-BLENDER_LOG_TAIL_CHARS) : next;
}
