import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';
import type { ArchitectureSchema, CreatePersonaDto, Persona } from '@kalio/types';
import { API_BASE } from './test-config';

/** Keep workflow fixtures isolated from saved persona profiles and parallel tests. */
export async function createWorkflowRoleProfiles(request: APIRequestContext, schemaId: string, executionProfileId: string) {
  expect(process.env['DATABASE_PATH']?.replaceAll('\\', '/')).toContain('playwright-stack/');
  const marker = `e2e-workflow-role-${randomUUID()}`;
  const ownedIds: string[] = [];
  const slotOverrides: Record<string, string> = {};
  const clones = new Map<string, string>();
  const close = async () => {
    for (const id of ownedIds) {
      const response = await request.delete(`${API_BASE}/personas/${id}`);
      expect(response.ok()).toBeTruthy();
    }
  };
  try {
    const response = await request.get(`${API_BASE}/architecture-registry/schemas/${schemaId}`);
    expect(response.ok()).toBeTruthy();
    const schema = await response.json() as ArchitectureSchema;
    for (const slot of schema.roleSlots) {
      let id = clones.get(slot.defaultPersonaId);
      if (!id) {
        const sourceResponse = await request.get(`${API_BASE}/personas/${slot.defaultPersonaId}`);
        expect(sourceResponse.ok()).toBeTruthy();
        const source = await sourceResponse.json() as Persona;
        const data: CreatePersonaDto = {
          name: `${source.name} ${marker}`,
          systemPrompt: `${source.systemPrompt}\nFixture identity: ${marker}`,
          model: source.model, executionProfileId,
          allowedTools: source.allowedTools, providerToolNames: source.providerToolNames,
          skillIds: source.skillIds, mcpPolicy: source.mcpPolicy,
          ...(source.maxToolAttempts != null ? { maxToolAttempts: source.maxToolAttempts } : {}),
        };
        const created = await request.post(`${API_BASE}/personas`, { data });
        expect(created.ok()).toBeTruthy();
        id = (await created.json() as Persona).id;
        ownedIds.push(id);
        clones.set(slot.defaultPersonaId, id);
      }
      slotOverrides[slot.id] = id;
    }
    return { marker, slotOverrides, close };
  } catch (error) {
    await close();
    throw error;
  }
}
