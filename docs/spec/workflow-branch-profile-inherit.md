# Workflow steps inherit the chat's execution profile unless the persona pins one (T-19)

Status: AS-BUILT rev 2.
- User decision: D-20261213-24 "Default = inherit".
- Judge round 1: ACCEPT WITH CONDITIONS (11, none blocking). Applied below.

Date: 2026-12-13.

## 1. Problem and evidence

T-11 retest 5: the QA script picked **Anthropic · claude-haiku-5-5** in the host composer. The Talk header showed haiku, but every workflow step answered with **claude-sonnet-5-5** (response badges).

DB evidence (QA stack):
- The host `fB_AaBGe…` and the workflow root both have `executionProfileId = direct-0a58…` (anthropic, `claude-haiku-5-5`).
- All 5 branch sessions have `local-direct-default`, which resolves to sonnet.

Cause, in `session-architecture-branch.ts:32`: `const selectedId = personaProfile ?? parent.executionProfileId!;`
- `personaProfile` comes from `personas.execution_profile_id`, which is `NOT NULL DEFAULT 'local-direct-default'` (`schema.ts:53`, migration 0027).
- So it is never `undefined` for a stored persona. The `??` fallback to the root's (host's) profile never runs, and the user's choice never reaches the steps.

## 2. Decision (D-20261213-24)

When a workflow step's persona profile is still `local-direct-default`, the step inherits the root's profile, which is the host's choice. A persona deliberately pinned to another profile keeps its pin.

Accepted trade-off: a persona cannot deliberately pin `local-direct-default`, because that value means "not pinned".

## 3. Rule

```
personaProfile = await ports.personaProfile(dto.personaId)        // unchanged: blank string → 409
pinned = personaProfile !== undefined && personaProfile !== LOCAL_DIRECT_DEFAULT_PROFILE_ID
selectedId = pinned ? personaProfile : parent.executionProfileId
```

The mock-profile rejection now applies **only to a pinned profile**. An inherited profile is the one the root (host) already runs on, so admitting it exposes nothing new.
- Why: the mock E2E hosts are bound to a `provider: 'mock'` fixture profile (`apps/e2e/tests/helpers/mock-launch-profile.ts`). Rejecting the inherited profile would 409 every mock workflow, which ran on `local-direct-default` before.
- This replaces the judge's suggested P7 (409).

All later checks run on `selectedId` as before:
- `assertEnabled`, profile id echo and the mock-profile rejection;
- the Goal-protocol "same as host" check;
- the scope fences;
- the race fence that re-reads the persona profile and compares the raw value.

The constant `LOCAL_DIRECT_DEFAULT_PROFILE_ID = 'local-direct-default'` is local to `session-architecture-branch.ts`. The other literals in the codebase (`sessions.service.ts`, `projects.service.ts`, `remote-session-launch.service.ts`) are untouched; this is a one-file change.

## 4. States (profile source of one branch session)

```mermaid
stateDiagram-v2
    [*] --> ReadPersona: branch session creation
    ReadPersona --> Rejected409: persona profile blank
    ReadPersona --> Inherit: persona profile undefined
    ReadPersona --> Inherit: persona profile is local-direct-default
    ReadPersona --> Pinned: any other persona profile
    Inherit --> Admit: selectedId = root profile (host choice)
    Pinned --> Admit: selectedId = persona profile
    Admit --> Persisted: enabled, not mock, goal and scope fences pass
    Admit --> Rejected409: disabled, mock, goal mismatch or scope change
```

| # | Persona profile | Root (host) profile | Branch gets | Before |
|---|---|---|---|---|
| P1 | `local-direct-default` | `direct-0a58` (haiku) | `direct-0a58` | `local-direct-default` (**bug**) |
| P2 | `sol` (pinned) | `direct-0a58` | `sol` | same |
| P3 | undefined (persona not found) | `direct-0a58` | `direct-0a58` | same |
| P4 | `local-direct-default` | `local-direct-default` | `local-direct-default` | same |
| P5 | `local-direct-default`, Goal protocol | `direct-0a58` | `direct-0a58`, passes the goal check | **409** "Goal receipt branches must retain their host execution profile." |
| P6 | blank string | any | 409 | same |
| P7 | `local-direct-default` | a mock fixture profile (E2E only) | the host's mock profile (admitted) | `local-direct-default` |
| P8 | pinned to a mock profile | any | 409 | same |
| P9 | `local-direct-default` | a CLI profile (`codex-app-server`, `devin-cli-acp`) | the CLI profile: every unpinned step becomes a CLI child | `local-direct-default` (direct LLM) |

## 5. Sequence

```mermaid
sequenceDiagram
    participant R as ArchitectureRunPreparation
    participant B as createArchitectureBranchSession
    participant P as personas.getSessionConfig
    participant E as ExecutionProfileService
    R->>B: create branch (rootSessionId, slot persona)
    B->>P: personaProfile(personaId)
    P-->>B: local-direct-default
    B->>B: not pinned, so selectedId = root.executionProfileId (direct-0a58)
    B->>E: assertEnabled(direct-0a58)
    E-->>B: haiku profile
    B-->>R: branch persisted with direct-0a58
```

## 6. Journey

```mermaid
journey
    title User picks a model for a workflow
    section Before
      Picks haiku in the host composer: 4: User
      Steps answer with sonnet badges: 1: User
    section After
      Picks haiku in the host composer: 4: User
      Every non-pinned step answers with haiku: 5: User
```

## 7. Edge cases

| # | Case | Expected | Test |
|---|---|---|---|
| E1 | P1 | branch = root profile; `assertEnabled` called with the root profile | unit (red before) |
| E2 | P2, pinned persona | pinned profile | existing unit (`binds the saved persona profile %s`) |
| E3 | P5, Goal protocol with a default persona | admitted with the host profile | unit (red before) |
| E4 | the persona changes from default to pinned during registration | 409, raw value compare (existing fence) | existing unit |
| E5 | the root profile is disabled at creation | 409, no fallback | existing unit (`rejects disabled profiles`) |
| E6 | sqlite path: default persona + non-default host, after reload | the branch row stores the host profile | sqlite spec (red before) |
| E7 | user persona edit (`session-profile-update`), remote launch | unchanged: not workflow steps | — |
| E8 | the persona changes from default to pinned during registration | 409; the fence compares raw values | unit |
| E9 | the inherited host profile is disabled | 409, `assertEnabled` called with the host id, no fallback | unit |
| E10 | the host profile changes after some branches exist | mixed branches; predates this change | out of scope |

Creation paths: the only creator of a branch session is `architecture-run-preparation` → `SessionsService.createWithId({ architectureBranch })` → `createArchitectureBranchSession`, checked with a grep of `apps/*/src`. Ordinary child creation already inherits the parent.

Persona editor: it still offers `local-direct-default`. Choosing it means "inherit", not a pin. This is the accepted trade-off.

## 8. Layers

| Layer | Change |
|---|---|
| API | `session-architecture-branch.ts`: the `pinned` rule (about 3 lines) |
| Tests | `session-architecture-branch.spec.ts` (E1, E3), `session-architecture-branch.sqlite.spec.ts` (E6) |
| Docs | this spec; a line in `technical-documentation-kalio.md` for the persona/profile precedence |
| FE | none. Badges and the header already read the effective profile. |

## 9. Proof (as-built, 2026-12-13)

- Red before the change: P1, P5, the old P7 and E9 (unit, 4 failures), and E6 sqlite (`expected 'local-direct-default' to be 'sol'`). E6 also asserts that runtime resolution gives the host model after reload.
- After the change: branch specs 25/25, API full suite 8476 pass, tsc and lint clean.
- Mock E2E on a fresh build: `architecture-coding-review-launch.spec.ts` and `agentflow-goal-guard.spec.ts`, 15/15 pass (P4, P7 and the Goal path unbroken).
- **Live check, 2026-12-13: PASS.** Built QA stack @f0fc0de9, saved anthropic provider, one `lab_a11y` run launched from the FE with "Anthropic · claude-haiku-5-5" picked. Run `WVMghSy…` completed in about 86 s.
  - All 5 role personas are unpinned (`local-direct-default`).
  - Host, root and all 5 branches store `direct-0a5805e2…` (haiku).
  - Every branch assistant message is attributed `anthropic / claude-haiku-5-5`.
  - The header and the router badge show haiku. The host Talk view contains no `claude-sonnet-5-5`.

### 9.1 Original plan

- Test first: E1, E3 and E6 are red on the current code.
- Gates: API full suite, tsc, lint.
- Live: a built QA stack, a workflow launched from the FE with a non-default profile picked in the composer. The branch rows' `execution_profile_id` must equal the host's, and the response badges must show the picked model. With the mock provider, check the DB rows; the badge check needs a real provider, so it is optional.
