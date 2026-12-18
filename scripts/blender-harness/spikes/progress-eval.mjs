// T-68 spike: a "progress estimator" that names the parts of a model and scores each part's
// completeness against the reference, on renders a harness run already produced (no modeler spend).
// Usage: node scripts/blender-harness/spikes/progress-eval.mjs --run <runDir> --ref <name> --models openai:gpt-6.1-terra,openai:gpt-6.2-sol
// Keys come from env `openai` only; nothing printed or written contains them.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendLedger, readLedger } from '../ledger.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const ledgerPath = join(repoRoot, 'outputs/blender-harness/spend.json');
const PRICES = { 'gpt-6.1-terra': [1, 5, 0.1], 'gpt-6.2-sol': [2, 10, 0.2] };
const LEDGER_CAP_USD = 36.5;

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, a) => (i % 2 ? acc : [...acc, [v.replace(/^--/, ''), a[i + 1]]]), []));
const runDir = resolve(args.run);
const refPng = join(here, '../references', `${args.ref}.png`);
const refTxt = readFileSync(join(here, '../references', `${args.ref}.txt`), 'utf8');
const models = (args.models ?? 'openai:gpt-6.1-terra').split(',').map((m) => m.split(':')[1]);
const renders = readdirSync(runDir).filter((f) => f.endsWith('.views.png'))
  .sort((a, b) => Number(a.match(/_v(\d+)\./)[1]) - Number(b.match(/_v(\d+)\./)[1]));

const SYSTEM = `You estimate how complete a low-poly 3D model is compared with the reference the client ordered.
The first image is the REFERENCE. The second image is the current RENDER (2x2: front, side, back, face close-up).
1. List the parts the reference defines, 8 to 12 of them, at the level an artist would plan work (for a character: head shape, eyes and brows, nose, mouth, ears, hair, torso garment, belt, bag and strap, arms and hands, legs, boots).
2. For each part give percent complete: 0 = missing; 30 = a placeholder block; 50 = present but clearly wrong shape, size or position; 80 = right shape with visible differences; 100 = matches the reference at this low-poly level. Judge shape, proportion, position and colour, not polygon count.
3. Give the overall percent, weighting each part by how much it affects whether the client would accept the model (face and silhouette weigh most).
4. Name the one next fix that would raise the overall percent most.
Score only what is visible in the render. Do not reward effort or reward a part for existing.`;

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['parts', 'overallPercent', 'nextFix'],
  properties: {
    parts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['part', 'percent', 'gap'],
      properties: { part: { type: 'string' }, percent: { type: 'integer' }, gap: { type: 'string' } } } },
    overallPercent: { type: 'integer' },
    nextFix: { type: 'string' },
  },
};

const dataUrl = (p) => `data:image/png;base64,${readFileSync(p).toString('base64')}`;

async function estimate(model, renderPath) {
  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.openai}` },
    body: JSON.stringify({
      model, instructions: SYSTEM, store: false, max_output_tokens: 8000,
      text: { format: { type: 'json_schema', name: 'progress_estimate', strict: true, schema: SCHEMA } },
      // Stable prefix first (reference + checklist), the render last, so repeated calls hit the prompt cache.
      input: [{ role: 'user', content: [
        { type: 'input_text', text: `REFERENCE description and checklist:\n${refTxt}` },
        { type: 'input_image', image_url: dataUrl(refPng) },
        { type: 'input_text', text: 'Current RENDER:' },
        { type: 'input_image', image_url: dataUrl(renderPath) },
      ] }],
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`openai ${res.status}: ${body.error?.message ?? 'error'}`);
  if (body.status !== 'completed') throw new Error(`openai status ${body.status}`);
  const text = body.output.filter((o) => o.type === 'message').flatMap((o) => o.content)
    .filter((c) => c.type === 'output_text').map((c) => c.text).join('');
  const cached = body.usage.input_tokens_details?.cached_tokens ?? 0;
  const [pin, pout, pcached] = PRICES[model];
  const usd = ((body.usage.input_tokens - cached) * pin + cached * pcached + body.usage.output_tokens * pout) / 1e6;
  return { estimate: JSON.parse(text), usd, tokensIn: body.usage.input_tokens, cached, tokensOut: body.usage.output_tokens };
}

if (readLedger(ledgerPath).totalUsd > LEDGER_CAP_USD - 0.5) throw new Error('ledger too close to the cap');
const results = [];
let spent = 0;
for (const model of models) {
  for (const file of renders) {
    try {
      const r = await estimate(model, join(runDir, file));
      spent += r.usd;
      results.push({ model, render: file, ...r });
      console.log(`${model} ${file}: ${r.estimate.overallPercent}%  (${r.estimate.parts.map((p) => `${p.part} ${p.percent}`).join(', ')})  next: ${r.estimate.nextFix}  [$${r.usd.toFixed(4)}, cached ${r.cached}/${r.tokensIn}]`);
    } catch (err) {
      console.log(`${model} ${file}: FAILED ${err.message}`);
      results.push({ model, render: file, error: err.message });
    }
  }
}
writeFileSync(join(runDir, 'progress-eval.json'), JSON.stringify(results, null, 2));
const total = appendLedger(ledgerPath, { kind: 'progress-eval', run: runDir.split('/').pop(), usd: spent, at: new Date().toISOString() });
console.log(`spent ≈$${spent.toFixed(3)}; ledger ≈$${total.toFixed(2)}`);
