// Judge-only A/B: the same renders, judged by several models under several prompt variants.
// Usage: node scripts/blender-harness/judge-eval.mjs --cases <dir> --judges anthropic:claude-sonnet-5-5,openai:gpt-6.1-terra --variants V0,V1,V2
//   A judge may carry a reasoning effort: openai:gpt-6.1-terra@none, anthropic:claude-fable-5-2@low (T-69).
// <dir>/<case>/{reference.png,views.png,facts.json,expect.txt}; expect.txt is "accept", "reject" or "borderline" (not scored).
// Keys come from env `ant` / `openai` only; nothing is printed or written that contains them.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JUDGE_VARIANTS, factsForVariant, verdictAccepts } from './judge-variants.mjs';
import { appendLedger } from './ledger.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ledgerPath = join(repoRoot, 'outputs/blender-harness/spend.json');
const PRICES = {
  'claude-sonnet-5-5': [2, 10], 'claude-haiku-4-5': [1, 5], 'claude-opus-5-5': [4, 20], 'claude-fable-5-2': [8, 40],
  'gpt-6.1-terra': [1, 5], 'gpt-6.2-sol': [2, 10], 'gpt-6-luna': [1, 5], 'gpt-6.3-astra': [8, 40],
};
const MAX_USD = 2.5;
const LEDGER_CAP_USD = 36.5; // shared harness cap (D-66)

function parseArgs() {
  const out = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) out[argv[i].replace(/^--/, '')] = argv[i + 1];
  return {
    cases: resolve(out.cases),
    judges: (out.judges ?? 'anthropic:claude-sonnet-5-5,openai:gpt-6.1-terra').split(','),
    variants: (out.variants ?? 'V0,V1,V2').split(','),
  };
}

const dataUrl = (path) => `data:image/png;base64,${readFileSync(path).toString('base64')}`;

async function callAnthropic(model, system, text, images, effort) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ant, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model, max_tokens: 16000, system,
      ...(effort ? { output_config: { effort } } : {}),
      messages: [{ role: 'user', content: [
        ...images.map((p) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: readFileSync(p).toString('base64') } })),
        { type: 'text', text },
      ] }],
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`anthropic ${res.status}: ${body.error?.message ?? 'error'}`);
  if (body.stop_reason !== 'end_turn') throw new Error(`anthropic stop_reason ${body.stop_reason}`);
  return {
    text: body.content.filter((b) => b.type === 'text').map((b) => b.text).join(''),
    tokensIn: body.usage.input_tokens, tokensOut: body.usage.output_tokens,
  };
}

async function callOpenAI(model, system, text, images, effort) {
  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.openai}` },
    body: JSON.stringify({
      model, instructions: system, store: false, max_output_tokens: 16000,
      ...(effort ? { reasoning: { effort } } : {}),
      input: [{ role: 'user', content: [
        ...images.map((p) => ({ type: 'input_image', image_url: dataUrl(p) })),
        { type: 'input_text', text },
      ] }],
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`openai ${res.status}: ${body.error?.message ?? 'error'}`);
  if (body.status !== 'completed') throw new Error(`openai status ${body.status}`);
  const textOut = body.output.filter((o) => o.type === 'message')
    .flatMap((o) => o.content).filter((c) => c.type === 'output_text').map((c) => c.text).join('');
  return { text: textOut, tokensIn: body.usage.input_tokens, tokensOut: body.usage.output_tokens };
}

function parseVerdict(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

function addToLedger(usd, note) {
  return appendLedger(ledgerPath, { runId: `judge-eval-${Date.now()}`, object: 'judge-eval', pair: note, status: 'completed', usd });
}

async function main() {
  const opts = parseArgs();
  const cases = readdirSync(opts.cases).filter((c) => existsSync(join(opts.cases, c, 'views.png'))).sort();
  const outDir = join(repoRoot, 'outputs/blender-harness/judge-eval', new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(outDir, { recursive: true });
  const rows = [];
  let usd = 0;
  const spent = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, 'utf8')).totalUsd : 0;
  for (const judge of opts.judges) {
    const [provider, spec] = judge.split(':');
    const [model, effort] = spec.split('@');
    const call = provider === 'anthropic' ? callAnthropic : callOpenAI;
    for (const variant of opts.variants) {
      for (const c of cases) {
        if (usd >= MAX_USD || spent + usd >= LEDGER_CAP_USD) throw new Error(`Eval budget reached (eval ${usd.toFixed(2)}, ledger ${(spent + usd).toFixed(2)})`);
        const dir = join(opts.cases, c);
        const facts = factsForVariant(JSON.parse(readFileSync(join(dir, 'facts.json'), 'utf8')), variant);
        const expect = readFileSync(join(dir, 'expect.txt'), 'utf8').trim();
        const text = `facts.json:\n${JSON.stringify(facts)}\n\nJudge this delivery.`;
        const row = { judge: model, effort: effort ?? 'default', variant, case: c, expect };
        const started = Date.now();
        try {
          const out = await call(model, JUDGE_VARIANTS[variant], text, [join(dir, 'reference.png'), join(dir, 'views.png')], effort);
          row.seconds = Math.round((Date.now() - started) / 1000);
          row.tokensOut = out.tokensOut;
          const [pin, pout] = PRICES[model] ?? [5, 25];
          row.usd = (out.tokensIn * pin + out.tokensOut * pout) / 1e6;
          usd += row.usd;
          row.verdict = parseVerdict(out.text);
          row.raw = row.verdict ? undefined : out.text;
          row.accepted = verdictAccepts(row.verdict);
          if (expect !== 'borderline') row.correct = row.verdict !== null && row.accepted === (expect === 'accept');
        } catch (error) {
          row.error = error instanceof Error ? error.message : String(error);
        }
        rows.push(row);
        console.log(`${model}@${row.effort} ${variant} ${c}: ${row.error ?? (row.accepted ? 'ACCEPT' : 'REJECT')} (expect ${expect}) $${(row.usd ?? 0).toFixed(3)} ${row.seconds ?? '-'}s out=${row.tokensOut ?? '-'}`);
      }
    }
  }
  writeFileSync(join(outDir, 'results.json'), JSON.stringify(rows, null, 2));
  const total = addToLedger(usd, `judges ${opts.judges.join('+')} x ${opts.variants.join('/')}`);
  console.log(`eval ≈$${usd.toFixed(3)}; ledger total ≈$${total.toFixed(2)}; results ${outDir}`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
