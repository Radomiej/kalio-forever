import { describe, expect, it } from 'vitest';
import { buildSubagentLLMAuditData } from './subagent-llm-audit.helpers';

const globalConfig = { provider: 'anthropic' as const, model: 'claude-sonnet-5-5', source: 'db' as const };

describe('buildSubagentLLMAuditData', () => {
  it('records the execution profile that runs the branch, not the global active credential (T-34)', () => {
    const data = buildSubagentLLMAuditData(globalConfig, 'persona-model', undefined, { provider: 'openai', model: 'gpt-6.1-terra' });
    expect(data).toMatchObject({ provider: 'openai', model: 'gpt-6.1-terra', modelSource: 'profile' });
  });

  it('uses the same precedence as the executed model: profile before request and persona', () => {
    const data = buildSubagentLLMAuditData(globalConfig, 'persona-model', 'gpt-6.2-sol', { provider: 'openai', model: 'gpt-6.1-terra' });
    expect(data).toMatchObject({ provider: 'openai', model: 'gpt-6.1-terra', modelSource: 'profile', requestModel: 'gpt-6.2-sol' });
  });

  it('falls back to the global config without a profile', () => {
    expect(buildSubagentLLMAuditData(globalConfig, undefined, undefined)).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5-5', modelSource: 'db' });
  });
});
