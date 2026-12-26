# HITL persona delete guard (T-09 part B)

Status: AS-BUILT (rev 3). Judge round 1 and 2: accept with conditions; all conditions applied below.. Owner: Claude. TODO: T-20261213-09. Decision D-31: "Block delete + warn".

## 1. Problem

HITL settings store persona ids as plain app settings (`hitl.autoPersonaId`, `hitl.representativePersonaId`, `hitl.externalPolicyPersonaId`; no foreign key). `DELETE /api/personas/:id` deletes without checking them.

When the deleted persona was in use:
- auto approval throws `Auto HITL persona <id> was not found.`;
- the policy falls back to manual review;
- an `hitl_approval_evaluation_failed` audit row is written for every tool call.

Nothing tells the user why. The HITL settings select shows "Select a persona…" while the stored id is still the deleted one. Found in QA on 2026-12-13.

Part A of T-09 (a run completing during a pending approval) did not reproduce; see TODO T-26/T-27.

## 2. Rule

A persona is **in use by HITL** when a role that reads its id is active. The rule is the write-side check in `HitlConfigService.updateConfig` (`ensurePersonaExists`). The runtime readers were checked against it:

| Reader | Reads | When |
|---|---|---|
| `HitlPolicyService.resolveApproval` | `autoPersonaId` | mode `auto` |
| `HitlPolicyService.resolveWithJev` | `autoPersonaId` | mode `jev`, `jevFallbackToPersona === true`, Jev undecided or failed. This includes `confirmationAuthority = human_then_decision`, which still goes through `resolveWithJev`. |
| `HitlPolicyService.resolveUnattendedApproval` | `representativePersonaId` | `unattendedFallback = representative` and mode `manual` or `auto` (`bypass`, `jev`, `ollama` return earlier) |
| `SecurityPolicyService` | `externalPolicyPersonaId` | `externalPolicyEnabled` |

Mode `ollama` never reads `autoPersonaId`. No reader is active under a condition `updateConfig` does not validate. The representative write rule is broader than its reader: it ignores the mode. The guard follows the write rule, because a config that keeps the deleted id would fail its next save with the existing 400.

| Role label (message order) | Setting | Active when (exact string match on the stored value) |
|---|---|---|
| `approval persona` | `hitl.autoPersonaId` | `hitl.mode = 'auto'`, or `hitl.mode = 'jev'` and `hitl.jevFallbackToPersona = 'true'` |
| `representative` | `hitl.representativePersonaId` | `hitl.unattendedFallback = 'representative'` |
| `external policy persona` | `hitl.externalPolicyPersonaId` | `hitl.externalPolicyEnabled = 'true'` |

The stored id is trimmed before it is compared, as `normalizePersonaId` does. A missing or malformed value means the role is inactive. (`parseStoredJevFallback` throws on a malformed value; the guard treats it as inactive instead. Both sides carry this in the sync note.)

`DELETE /api/personas/:id`:
- not found → 404 (unchanged);
- in use → **409**, nothing deleted. Message: `Persona "<name>" is used by HITL as <roles>. Choose another persona or turn that role off in Settings → HITL first.`, where `<roles>` lists the labels above in table order, joined with `, `;
- otherwise → 204 (unchanged). A stored id whose role is inactive does not block. It stays stored and the UI marks it (§4). Enabling that role later fails with the existing 400 `Auto HITL persona "<id>" was not found.`; that message shows the id, not the name, for all three roles. This is known and unchanged.

```mermaid
flowchart TD
    D[DELETE /api/personas/:id] --> F{persona exists?}
    F -- no --> E404[404]
    F -- yes --> R["read getAll('hitl.')"]
    R --> A{any active role uses this id?}
    A -- yes --> E409["409: used by HITL as role(s)"]
    A -- no --> X[delete] --> E204[204]
```

## 3. Where the code goes

**Module boundaries**
- `HitlModule` imports `PersonaModule`, so persona code cannot import HITL services.
- The rule therefore lives in the shared database layer: `DatabaseModule` is `@Global` and provides `AppSettingsService`, so `PersonaService` injects it directly.

**New file `database/hitl-persona-references.ts`**
- `HITL_PERSONA_RULE_KEYS` holds the seven keys the rule reads: `mode`, `autoPersonaId`, `jevFallbackToPersona`, `unattendedFallback`, `representativePersonaId`, `externalPolicyEnabled`, `externalPolicyPersonaId`.
- `hitlRolesUsingPersona(settings, personaId): string[]` takes `settings` from `AppSettingsService.getAll('hitl.')`.

**`HitlConfigService`**
- `HITL_SETTING_KEYS` spreads `HITL_PERSONA_RULE_KEYS`, so those seven key strings exist once.
- `updateConfig` and the helper both carry a sync note.

**`PersonaService`**
- The constructor gains `AppSettingsService`.
- `remove` reads `getAll('hitl.')` after `findOne` and throws `ConflictException` when roles are returned.

**Specs that need `AppSettingsService` provided**
- The persona specs build `PersonaService` through `Test.createTestingModule`: `persona.service.spec.ts` and `persona-service-race-condition.spec.ts`. They need an `AppSettingsService` provider.
- Other specs that list `PersonaService` mock it with `useValue`, so they are unaffected. The full API suite confirms this.

**Race**
- A config change between the check and the delete is not locked. This is acceptable: it is a single-user localhost app, and the worst case is today's behaviour (manual fallback plus an audit row).

**Delete call sites (whole `apps/*/src` grep)**

| Path | Through `remove`? |
|---|---|
| `PersonaController` `DELETE /personas/:id` | yes, so guarded |
| `persona_delete` native tool (`persona.tools.ts`, `requiresConfirmation`) | yes, so guarded; the 409 reaches the agent as a tool error |
| Any other `delete(personas)` | none; the only one is inside `remove` |
| Seed bootstrap (`onApplicationBootstrap`) | inserts or updates only, never deletes; no reset or reseed path exists |

## 4. Frontend

**Persona editor**
- `PersonaEditorPanel.handleDelete` catches the rejection and sets an error state (no empty catch).
- The message is `response.data.message` when that is a non-empty string; otherwise `Could not delete the persona. Try again.`
- The error shows as an alert next to Delete. The editor stays open, and `PersonaPanel` keeps the persona listed and selected.
- The error clears when `persona.id` changes.

**HITL settings: approval select enabled state**
- The approval select is enabled when `mode === 'auto' || (mode === 'jev' && jevFallbackToPersona)`.
- Under the same condition, the save payload sends `autoPersonaId`.
- This mirrors the backend rule and carries a sync note.
- Without it, a 409 in `jev` with fallback would tell the user to change a select they cannot use.

**HITL settings: stale-id handling (all three selects)**
- A shared helper renders the extra option and the warning, which keeps `HITLSettingsPanel.tsx` under 500 LOC.
- When the personas fetch has succeeded and the stored id is not in the list:
  - the select always gets an option `Deleted persona` for that id, so the value matches;
  - the warning "The selected persona no longer exists. Choose another persona." shows only when that select's role is active and the select is enabled.
- Nothing is marked before the personas fetch succeeds. The marking is gated on `loaded`, which `load()` sets only after both the config and personas fetches succeed; before that the ids are the `DEFAULT_CONFIG` nulls. A failed load shows the error and leaves `loaded` false. A test covers the failed fetch.

## 5. Edge cases

| Case | Result |
|---|---|
| Approval persona, mode `manual` or `ollama` | 204 (role inactive); the select keeps `Deleted persona`, no warning (disabled) |
| Mode `jev`, fallback `'true'`, approval persona | 409; the approval select is enabled so the user can change it |
| Mode `jev`, fallback missing or malformed | 204 |
| Same persona in two active roles | 409 naming both, in table order |
| Representative id set, fallback `pause` | 204 |
| Representative fallback on, mode `jev` | 409 (write rule; see §2) |
| External id set, external disabled | 204 |
| Stored id with surrounding spaces | trimmed; matches |
| Settings rows missing | nothing active, 204 |
| `persona_delete` tool on an in-use persona | tool error carrying the 409 message |

## 6. Tests (red first)

- **`hitl-persona-references.spec.ts`**: each table row, inactive roles, two roles with order, missing settings, malformed values, a trimmed id, `ollama` with an approval id.
- **Parity test** (`hitl-persona-references.parity.spec.ts`):
  - runs `HitlConfigService.updateConfig` against an in-memory `AppSettingsService` stand-in with `get`/`set`/`delete`/`getAll`, and a persona lookup that finds the ids;
  - asserts `hitlRolesUsingPersona(getAll('hitl.'), id)` for each active role, for `jev` with fallback, and for `ollama` with a stored approval id (no roles).
- **`persona.service.spec.ts`**:
  - in use: `ConflictException` with the exact message, and no `delete` call;
  - unused: still deletes.
- **`PersonaEditorPanel.test.tsx`**: a rejected delete shows the server message; a network error shows the fallback; the error clears on persona change.
- **`PersonaPanel.test.tsx`**: after a rejected delete the persona stays listed and selected.
- **`HITLSettingsPanel.test.tsx`**:
  - a missing id shows `Deleted persona` for each of the three selects;
  - the warning shows only when the role is active;
  - the approval select is enabled in `jev` with fallback, and the payload carries `autoPersonaId`.
- **Existing `hitl-config.service.spec.ts`** stays green (keys moved, behaviour unchanged).
- **Closing check**: before the TODO closes, one FE visual check on a QA stack of the 409 alert and the `Deleted persona` state.

## 7. Judge round 2 conditions (applied)

- **Defaults for missing rows.** `getConfig` defaults mode to `manual`, `jevFallbackToPersona` to `false` (a null row; a malformed one throws), `unattendedFallback` to `pause` and `externalPolicyEnabled` to `false`. All are inactive, so the guard's "missing means inactive" matches the readers. The parity spec asserts this.
- **Enabled state of the other selects.** The representative select is enabled when `unattendedFallback = representative` (any mode). The external select is enabled when `externalPolicyEnabled`. Both equal their role's active condition, so every 409 points at a select the user can change. Jev with fallback on and a null `autoPersonaId` is rejected by `updateConfig` with the existing 400 "Jev persona fallback requires a configured persona."
- **Inverse parity.** `hitl-persona-references.parity.spec.ts` checks a 120-case matrix: mode (5) × fallback × unattended × external × the missing role. In every case, `updateConfig` returns the not-found 400 exactly when `hitlRolesUsingPersona` names that role, and otherwise saves.
- **Message.** The 409 message is `Persona "<name>" is used by HITL as <roles>. Choose another persona or turn that role off in Settings → HITL first.`

## 8. As built

**Backend**
- `apps/kalio-api/src/database/hitl-persona-references.ts` holds the seven keys and `hitlRolesUsingPersona`.
- `HitlConfigService` spreads those keys into its own key table.
- `PersonaService.remove` throws `ConflictException`.
- The rule sits in `database/` because `HitlModule` imports `PersonaModule`; no cross-module import was added.

**Frontend**
- `HITLSettingsPanel.PersonaOptions.tsx` provides `approvalPersonaActive` (FE sync note), `HitlPersonaOptions` and `DeletedPersonaWarning`. They are used by the approval, external and representative selects.
- `PersonaEditorPanel` shows the delete error (`persona-delete-error`).

**Tests**

| Spec | Tests |
|---|---|
| `hitl-persona-references.spec.ts` | 17 |
| `hitl-persona-references.parity.spec.ts` | 5 + 120 + 1 |
| `persona.service.spec.ts` | 2 new |
| `persona.tools.spec.ts` | 1 new |
| `PersonaEditorPanel.test.tsx` | 3 new |
| `PersonaPanel.test.tsx` | 1 new |
| `HITLSettingsPanel.test.tsx` | 9 new |

- The 11 new FE behaviour tests were red before the code.
- The tests that pin the failed-fetch case and Jev without fallback passed before the code; they guard current behaviour.

## Chats of a deleted persona (2026-12-26)

The database deletes a persona's chats together with it (`sessions.persona_id … ON DELETE CASCADE`). `PersonaService.remove` therefore moves the chats to the `default` persona first, in the same transaction:

- Chats and messages are kept, and their time of last change too. From the next message they use the default persona's instructions and tools; the delete dialog says so.
- `default` itself cannot be deleted (409). When it is missing, no persona is deleted (409).
- The persona's own saved values (`persona_kv`) are deleted with it. Its memory files stay.
- Saved AgentFlow runs and architecture nodes hold the persona id as text and are not changed. A run that is resumed with a deleted id gets no persona instructions, as before.
- `PersonaService.remove` must stay the only place that deletes personas; `persona.service.integration.spec.ts` fails when another one appears.
