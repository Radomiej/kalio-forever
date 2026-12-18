import { describe, expect, it } from 'vitest';
import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';
import type { ChatMessage } from '@kalio/types';
import { sanitizeToolResultContentForLLM } from './llm-history.utils';
import { elideSupersededBlenderRenders } from './superseded-blender-history.utils';

const code = (n: number) => `import bpy\n# version ${n}\n${'x = 1\n'.repeat(300)}`;
const result = (name: string) => JSON.stringify({
  ok: true, views: `renders/${name}/views.png`, singleViews: [], glb: `renders/${name}/model.glb`,
  facts: { ok: true, mesh_objects: 3, total_triangles: 120, overall_size_xyz: [1, 1, 2], objects: [{ name: 'Head', size_xyz: [0.2, 0.2, 0.3] }] },
  error: null, name, script: `models/${name}.py`, outDir: `renders/${name}`, logTail: 'log', codeSha256: 'abc', queueMs: 0, durationMs: 9,
});
const render = (id: string, name: string, n: number): ContextManagedLLMMessage[] => [
  { role: 'assistant', content: '', toolCalls: [{ id, name: 'blender_render', args: { name, code: code(n) } }] },
  { role: 'tool', toolCallId: id, content: result(name) },
];

describe('elideSupersededBlenderRenders', () => {
  const history: ContextManagedLLMMessage[] = [
    { role: 'user', content: 'model an elf' },
    ...render('c1', 'elf_v1', 1),
    { role: 'user', content: 'judge: fix the face' },
    ...render('c2', 'elf_v2', 2),
  ];

  it('replaces the script and facts of older renders with pointers to the saved files', () => {
    const out = elideSupersededBlenderRenders(history);
    const oldCall = out[1]!.toolCalls![0]!;
    expect(oldCall.args['name']).toBe('elf_v1');
    expect(String(oldCall.args['code'])).toContain('models/elf_v1.py');
    expect(String(oldCall.args['code']).length).toBeLessThan(200);
    const oldResult = JSON.parse(String(out[2]!.content)) as Record<string, unknown>;
    expect(oldResult).toMatchObject({ ok: true, name: 'elf_v1', script: 'models/elf_v1.py', views: 'renders/elf_v1/views.png' });
    expect(oldResult['facts']).toEqual({ mesh_objects: 3, total_triangles: 120, overall_size_xyz: [1, 1, 2], file: 'renders/elf_v1/facts.json' });
    expect(oldResult).not.toHaveProperty('logTail');
  });

  it('keeps the newest render whole and leaves rows, order and other messages unchanged', () => {
    const out = elideSupersededBlenderRenders(history);
    expect(out).toHaveLength(history.length);
    expect(out[4]).toBe(history[4]);
    expect(out[5]).toBe(history[5]);
    expect(out[0]).toBe(history[0]);
    expect(history[1]!.toolCalls![0]!.args['code']).toBe(code(1)); // input not mutated
  });

  it('returns the history unchanged with one render or none, and leaves non-JSON results alone', () => {
    const one = [...render('c1', 'elf_v1', 1)];
    expect(elideSupersededBlenderRenders(one)).toEqual(one);
    const odd: ContextManagedLLMMessage[] = [
      ...render('c1', 'elf_v1', 1).slice(0, 1), { role: 'tool', toolCallId: 'c1', content: 'Blender timed out' },
      ...render('c2', 'elf_v2', 2),
    ];
    expect(elideSupersededBlenderRenders(odd)[1]!.content).toBe('Blender timed out');
  });

  it('is idempotent, so a request built from already elided history is byte-identical (prompt cache)', () => {
    const once = elideSupersededBlenderRenders(history);
    expect(elideSupersededBlenderRenders(once)).toEqual(once);
  });

  it('keeps the elided result byte-identical through strict and wide tool-result sanitizing (T-65)', () => {
    const elided = String(elideSupersededBlenderRenders(history)[2]!.content);
    expect(sanitizeToolResultContentForLLM(elided)).toBe(elided);
    expect(sanitizeToolResultContentForLLM(elided, { stringCap: 20000 })).toBe(elided);
  });

  it('works on persisted chat rows (tool_result role) before they are converted for the provider', () => {
    const rows = history.map((message, index) => ({
      id: `r${index}`, sessionId: 's', createdAt: index,
      role: message.role === 'tool' ? 'tool_result' : message.role, content: String(message.content),
      ...(message.toolCalls ? { toolCalls: message.toolCalls } : {}), ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}),
    })) as ChatMessage[];
    const out = elideSupersededBlenderRenders(rows);
    expect(String(out[1]!.toolCalls![0]!.args['code'])).toContain('models/elf_v1.py');
    expect(JSON.parse(out[2]!.content)).toMatchObject({ name: 'elf_v1', script: 'models/elf_v1.py' });
    expect(JSON.parse(out[2]!.content)).not.toHaveProperty('logTail');
    expect(out[5]).toBe(rows[5]);
  });
});
