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

export const BLENDER_CAMERA_RANGE = { azimuth: 180, elevationMin: -10, elevationMax: 80, frameMin: 0.05, frameMax: 100 } as const;

/**
 * Camera for the ISO tile: azimuth 0 = straight at the front (-Y), positive turns toward the right (+X).
 * target + frameM (given together) turn the tile into a close-up: aim at target, frameM metres fill the frame.
 */
export interface BlenderCamera {
  azimuthDeg: number;
  elevationDeg: number;
  target?: [number, number, number];
  frameM?: number;
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Wrapper argv value: "az,el" or "az,el,x,y,z,frame". */
export function formatBlenderCamera(camera: BlenderCamera): string {
  const parts = [camera.azimuthDeg, camera.elevationDeg, ...(camera.target ? [...camera.target, camera.frameM] : [])];
  return parts.join(',');
}

export interface BlenderRenderArgs { name: string; code: string; timeoutSec: number; camera?: BlenderCamera }

function parseCamera(value: unknown): BlenderCamera {
  const { azimuth, elevationMin, elevationMax, frameMin, frameMax } = BLENDER_CAMERA_RANGE;
  const cam = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const { azimuthDeg: az, elevationDeg: el, target, frameM } = cam;
  const invalid = () => new Error(`Invalid camera: give azimuthDeg (-${azimuth}..${azimuth}) and elevationDeg (${elevationMin}..${elevationMax}); `
    + `for a close-up also target [x, y, z] and frameM (${frameMin}..${frameMax}) together.`);
  if (!isFiniteNumber(az) || Math.abs(az) > azimuth || !isFiniteNumber(el) || el < elevationMin || el > elevationMax) throw invalid();
  if (target === undefined && frameM === undefined) return { azimuthDeg: az, elevationDeg: el };
  if (!Array.isArray(target) || target.length !== 3 || !target.every(isFiniteNumber)
    || !isFiniteNumber(frameM) || frameM < frameMin || frameM > frameMax) throw invalid();
  return { azimuthDeg: az, elevationDeg: el, target: [target[0], target[1], target[2]], frameM };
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
  // Operator-set extra Python libraries for model scripts (e.g. sand3d); render_views.py adds them to sys.path.
  if (source['KALIO_BLENDER_PYTHONPATH']) env['KALIO_BLENDER_PYTHONPATH'] = source['KALIO_BLENDER_PYTHONPATH'];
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

/** Blender/glTF progress lines carry no information for the model once a render succeeded (T-59). */
const BLENDER_NOISE_LINE = /^(Fra:\d|\d\d:\d\d:\d\d(?:\.\d+)? \| INFO:|INFO Draco|Saved: '|\s*Time: \d|Blender quit|HARNESS_OK |\s*$)/;

/** Keeps the script's own output (prints, warnings) of a successful render; failures keep the full tail. */
export function quietSuccessLogTail(logTail: string): string {
  return logTail.split('\n').filter((line) => !BLENDER_NOISE_LINE.test(line)).join('\n');
}
