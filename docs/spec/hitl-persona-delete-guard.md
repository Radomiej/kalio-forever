# HITL persona delete guard (T-09 part B)

Status: MODEL rev 1 (judge pending). Owner: Claude. TODO: T-20261213-09. Decision D-31: "Block delete + warn".

## 1. Problem

HITL settings store persona ids as plain app settings (`hitl.autoPersonaId`, `hitl.representativePersonaId`, `hitl.externalPolicyPersonaId`; no foreign key). `DELETE /api/personas/:id` deletes without checking them.

When the deleted persona was in use:
- auto approval throws `Auto HITL persona <id> was not found.`;
- the policy falls back to manual review;
- an `hitl_approval_evaluation_failed` audit row is written for every tool call.

Nothing tells the user why. The HITL settings select shows "Select a persona…" while the stored id is still the deleted one. Found in QA on 2026-12-13.

Part A of T-09 (a run completing during a pending approval) did not reproduce; see TODO T-26/T-27.

## 2. Rule

A persona is **in use by HITL** when a role that reads its id is active. These are the same conditions `HitlConfigService.updateConfig` uses to call `ensurePersonaExists`:

| Role | Setting | Active when |
|---|---|---|
| Approval persona | `hitl.autoPersonaId` | `hitl.mode = auto`, or `hitl.mode = jev` and `hitl.jevFallbackToPersona = true` |
| Representative | `hitl.representativePersonaId` | `hitl.unattendedFallback = representative` |
| External policy | `hitl.externalPolicyPersonaId` | `hitl.externalPolicyEnabled = true` |

`DELETE /api/personas/:id`:
- not found → 404 (unchanged);
- in use by one or more active roles → **409**, nothing deleted. Message: `Persona "<name>" is used by HITL as <role>[, <role>]. Choose another persona in Settings → HITL first.`;
- otherwise → 204 (unchanged). A stored id whose role is inactive does not block. It stays stored; the UI flags it (below), and enabling the role later fails with the existing 400 "not found".

```mermaid
flowchart TD
    D[DELETE /api/personas/:id] --> F{persona exists?}
    F -- no --> E404[404]
    F -- yes --> R[read hitl.* settings]
    R --> A{any active role uses this id?}
    A -- yes --> E409["409: used by HITL as role(s)"]
    A -- no --> X[delete] --> E204[204]
```

## 3. Where the code goes

- Module rule: `HitlModule` imports `PersonaModule`, so persona code cannot import HITL services. The rule lives in the shared database layer, which both modules already use:
  - `database/hitl-persona-references.ts` exports `HITL_PERSONA_SETTING_KEYS` and `hitlRolesUsingPersona(settings, personaId)`.
  - `settings` is the record from `AppSettingsService.getAll('hitl.')`.
- `HitlConfigService` takes its three persona keys from `HITL_PERSONA_SETTING_KEYS`, so the key strings exist once. The "active when" conditions are the same rule as `updateConfig`; both places carry a sync note.
- `PersonaService.remove` reads `getAll('hitl.')` after `findOne`, and throws `ConflictException` when roles are returned.
- Race: a config change between the check and the delete is not locked. Single-user localhost; the worst case is today's behaviour (manual fallback with an audit row).

## 4. Frontend

- `PersonaEditorPanel` delete: on failure, show the server message in an error alert next to the Delete button and keep the editor open. Today the rejection is unhandled and nothing shows.
- HITL settings, all three persona selects (approval, representative, external): when the stored id is not in the personas list, add an option `Deleted persona` for that id, so the select does not look empty, and show a warning: "The selected persona no longer exists. Choose another persona." Saving with an active role still gets the existing 400.

## 5. Edge cases

| Case | Result |
|---|---|
| Persona is the approval persona, mode `manual` | 204 (role inactive); HITL settings flag the stale id if shown |
| Mode `jev`, fallback on, persona is approval persona | 409 |
| Same persona in two active roles | 409 naming both roles |
| Representative id set, fallback `pause` | 204 |
| External id set, external disabled | 204 |
| Seed persona deleted while unused | 204 (unchanged) |
| Settings rows missing | defaults apply: nothing active, 204 |

## 6. Tests (red first)

- `hitl-persona-references.spec.ts`: each row of the role table, inactive roles, two roles, missing settings, malformed values (`jevFallbackToPersona` not `true`).
- `persona.service.spec.ts`: remove → `ConflictException` with the exact message and no `delete` call when in use; 204 path still deletes.
- `PersonaEditorPanel.test.tsx`: a rejected delete shows the server message; the editor stays.
- `HITLSettingsPanel` test: a stored id missing from personas shows "Deleted persona" and the warning, for each of the three selects.
- Existing `hitl-config.service.spec.ts` stays green (keys moved, behaviour unchanged).
