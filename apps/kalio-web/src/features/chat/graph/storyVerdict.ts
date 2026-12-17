/**
 * Single verdict parser for the Execution Graph Story view (spec C5).
 * Verdicts are never guessed: without an explicit accept/pass flag the state is
 * "not_parsed" and the card shows the router decision only. A score is shown only
 * with a scale: an explicit `scale`/`maxScore`/`outOf`, or 10 when every value is in
 * 0..10 (the documented Kalio judge contract, docs/spec/blender-render-tool.md).
 */
export type StoryVerdictState = 'accepted' | 'sent_back' | 'not_parsed';

export interface StoryScore {
  label: string;
  value: number;
  scale: number;
}

export interface StoryFix {
  severity?: string;
  part?: string;
  view?: string;
  observed?: string;
  expected?: string;
  text: string;
}

export interface StoryVerdict {
  state: StoryVerdictState;
  renderName?: string;
  summary?: string;
  decision?: string;
  scores: StoryScore[];
  lowestScore?: StoryScore;
  fixes: StoryFix[];
  blockingCount: number;
  routedTo: string[];
}

export interface StoryVerdictInput {
  responseTexts: string[];
  decision?: string;
  routedTo: string[];
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(record: JsonRecord, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function parseRecord(text: string): JsonRecord | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    // Not JSON: callers fall through to balanced-brace extraction or "not parsed".
    return null;
  }
}

function balancedObjectFrom(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

export function extractVerdictJson(text: string): JsonRecord | null {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  if (!trimmed) return null;
  const direct = parseRecord(trimmed);
  if (direct) return direct;
  for (let start = trimmed.indexOf('{'); start >= 0; start = trimmed.indexOf('{', start + 1)) {
    const candidate = balancedObjectFrom(trimmed, start);
    const parsed = candidate ? parseRecord(candidate) : null;
    if (parsed) return parsed;
  }
  return null;
}

function explicitScale(record: JsonRecord): number | undefined {
  for (const key of ['scale', 'maxScore', 'outOf']) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  }
  return undefined;
}

function readScores(record: JsonRecord): StoryScore[] {
  const raw: Array<[string, number]> = [];
  if (isRecord(record.scores)) {
    for (const [label, value] of Object.entries(record.scores)) {
      if (typeof value === 'number' && Number.isFinite(value)) raw.push([label, value]);
    }
  } else if (typeof record.score === 'number' && Number.isFinite(record.score)) {
    raw.push(['score', record.score]);
  }
  if (raw.length === 0) return [];
  const scale = explicitScale(record) ?? (raw.every(([, value]) => value >= 0 && value <= 10) ? 10 : undefined);
  if (scale === undefined) return [];
  return raw.map(([label, value]) => ({ label, value, scale }));
}

function readFixes(record: JsonRecord): StoryFix[] {
  const fromFixes = Array.isArray(record.fixes) ? record.fixes.filter(isRecord) : [];
  const fromBlocking = Array.isArray(record.blocking_issues) ? record.blocking_issues.filter(isRecord) : [];
  const fixes = fromFixes.map((fix) => ({
    severity: stringField(fix, 'severity'),
    part: stringField(fix, 'part'),
    view: stringField(fix, 'view'),
    observed: stringField(fix, 'observed', 'problem'),
    expected: stringField(fix, 'expected'),
    text: stringField(fix, 'change', 'fix', 'observed', 'problem') ?? 'Fix without description',
  }));
  const blocking = fromBlocking.map((issue) => ({
    severity: 'blocking',
    part: stringField(issue, 'part'),
    view: stringField(issue, 'view'),
    observed: stringField(issue, 'problem', 'observed'),
    text: stringField(issue, 'fix', 'change', 'problem') ?? 'Blocking issue without description',
  }));
  return [...fixes, ...blocking];
}

function acceptFlag(record: JsonRecord): boolean | undefined {
  for (const key of ['accept', 'pass', 'accepted']) {
    if (typeof record[key] === 'boolean') return record[key] as boolean;
  }
  return undefined;
}

export function parseStoryVerdict(input: StoryVerdictInput): StoryVerdict {
  const notParsed: StoryVerdict = {
    state: 'not_parsed',
    decision: input.decision,
    scores: [],
    fixes: [],
    blockingCount: 0,
    routedTo: input.routedTo,
  };
  const record = input.responseTexts
    .map((text) => extractVerdictJson(text))
    .find((candidate): candidate is JsonRecord => candidate !== null && acceptFlag(candidate) !== undefined);
  if (!record) return notParsed;

  const scores = readScores(record);
  const fixes = readFixes(record);
  const lowestScore = scores.reduce<StoryScore | undefined>(
    (lowest, score) => (!lowest || score.value / score.scale < lowest.value / lowest.scale ? score : lowest),
    undefined,
  );
  return {
    state: acceptFlag(record) ? 'accepted' : 'sent_back',
    renderName: stringField(record, 'render'),
    summary: stringField(record, 'verdict', 'summary'),
    decision: input.decision,
    scores,
    lowestScore,
    fixes,
    blockingCount: fixes.filter((fix) => fix.severity === 'blocking').length,
    routedTo: input.routedTo,
  };
}

export function formatStoryScore(score: StoryScore): string {
  return `${score.value}/${score.scale}`;
}
