import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import yaml from 'js-yaml';
import { nanoid } from 'nanoid';
import { NativeSystemRegistry } from './native/native-system-registry.service';
import type { NativeSessionContext } from './native/native-system-registry.service';
import { AuditService } from '../chat/audit.service';
import { EntityStore, type Entity } from './entity-store';
import { guestScripts } from './guest-script-engine';
import { assertSafeKeys, isUnsafeKey } from './safe-key.util';

// ─── DSL types (systems.yml) ─────────────────────────────────────────────────

interface AssignEffect {
  assign: { target: string; expression: string };
}

interface SetEffect {
  type: 'set';
  target: string;
  value: unknown;
}

interface IfEffect {
  if: {
    condition: string;
    then: RawEffect[];
    else?: RawEffect[];
  };
}

interface CallNativeEffect {
  call_native: {
    system: string;
    args?: Record<string, string | unknown>;
    output?: string;  // dot-path where result is stored, e.g. "output.fetchedContent"
  };
}

// ─── ECS effects ─────────────────────────────────────────────────────────────

interface CreateEntityEffect {
  create_entity: {
    id: string;
    components?: Record<string, Record<string, unknown>>;
  };
}

interface DeleteEntityEffect {
  delete_entity: { id: string };
}

interface SetFieldEffect {
  set_field: { entity_id: string; component: string; field: string; value: unknown };
}

type RawEffect =
  | AssignEffect
  | SetEffect
  | IfEffect
  | CallNativeEffect
  | CreateEntityEffect
  | DeleteEntityEffect
  | SetFieldEffect
  | Record<string, unknown>;

interface ParsedSystem {
  id: string;
  name?: string;
  condition?: string;
  /** ECS component filter — effects run once per matching entity */
  query?: string[];
  effects?: RawEffect[];
}

// ─── Names and math helpers defined inside the guest engine ──────────────────

const EXPRESSION_HELPERS = `{
  // One object under both names, and defined even outside a query loop.
  for (const name of ['entity', 'entity_id']) if (!(name in globalThis)) globalThis[name] = undefined;
  if (entity !== undefined) input.entity = entity;
  const { floor, ceil, round, abs, min, max, sqrt, pow, random: unit } = Math;
  Object.assign(globalThis, {
    floor, ceil, round, abs, min, max, sqrt, pow,
    /** Random float in [min, max) */
    random: (low = 0, high = 1) => unit() * (high - low) + low,
    /** Linear interpolation */
    lerp: (a, b, t) => a + (b - a) * t,
  });
  Math.random = random;
  Math.lerp = lerp;
}`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function replaceContents(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const key of Object.keys(target)) if (!(key in source)) delete target[key];
  for (const [key, value] of Object.entries(source)) if (!isUnsafeKey(key)) target[key] = value;
}

const DEFAULT_VM_TIMEOUT_MS = 1000;
const MAX_VM_TIMEOUT_MS = 30_000;

function parseVmTimeoutMs(value: string | number | undefined): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.min(parsed, MAX_VM_TIMEOUT_MS)
    : DEFAULT_VM_TIMEOUT_MS;
}

// ─── Pending approval record ─────────────────────────────────────────────────

export interface PendingApproval {
  /** Unique ID for this specific approval request */
  id: string;
  system: string;
  /** Resolved args ready to pass to executeApproved() */
  args: Record<string, unknown>;
  /** dot-path in output where the result should be stored, if any */
  outputPath?: string;
  /** Human-readable label for the frontend */
  displayLabel: string;
}

// ─── Execution result ─────────────────────────────────────────────────────────

export interface EffectsProcessorResult {
  output: Record<string, unknown>;
  pendingApprovals: PendingApproval[];
  /** ECS snapshot — populated when systems.yml used create_entity / set_field. */
  entities: Entity[];
}

/** Internal context threaded through processEffect / processCallNative. Not exported. */
interface EffectRunContext {
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  pendingApprovals: PendingApproval[];
  sessionCtx: NativeSessionContext;
  entityStore?: EntityStore;
  strictExpressions: boolean;
}

// ─── Service ─────────────────────────────────────────────────────────────────

/**
 * Processes `systems.yml` effect pipelines for RA-Apps.
 *
 * Supported effects:
 * - `assign` — evaluates a JS expression in the guest engine, writes to output
 * - `{ type: 'set', target, value }` — sets a literal value
 * - `if` — evaluates a condition expression; runs then/else branches
 * - `call_native` — dispatches to NativeSystemRegistry; accumulates pending
 *   approvals for systems with `approval_required: true`
 */
@Injectable()
export class EffectsProcessorService {
  private readonly logger = new Logger(EffectsProcessorService.name);
  private readonly expressionTimeoutMs: number;

  constructor(
    private readonly nativeRegistry: NativeSystemRegistry,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    this.expressionTimeoutMs = parseVmTimeoutMs(
      config.get<string | number>('RAAPP_VM_TIMEOUT_MS', DEFAULT_VM_TIMEOUT_MS),
    );
  }

  /**
   * Parse systems.yml YAML and run all effect pipelines.
   *
   * Supports ECS via an optional pre-built EntityStore:
   * - If `entityStore` is provided, systems with a `query: [Component, ...]`
   *   field will execute their effects once per matching entity, injecting
   *   `entity_id` and `entity` into the expression context.
   * - ECS effects (`create_entity`, `delete_entity`, `set_field`) require
   *   an entityStore to be passed; they are silently skipped otherwise.
   *
   * @param systemsContent  Raw systems.yml YAML string
   * @param inputs          Input data for the RA-App
   * @param sessionCtx      Session context (used by native systems)
   * @param entityStore     Optional ECS store — created externally per execution
   * @returns Computed output map, any pending approvals, and entity snapshot
   */
  async processSystemsYaml(
    systemsContent: string,
    inputs: Record<string, unknown>,
    sessionCtx: NativeSessionContext,
    entityStore?: EntityStore,
    strictExpressions = false,
  ): Promise<EffectsProcessorResult> {
    const parsed = yaml.load(systemsContent) as { systems?: ParsedSystem[] } | null;
    if (strictExpressions && !Array.isArray(parsed?.systems)) {
      throw new Error('Invalid RA-App systems definition. Expected a systems array.');
    }
    const systems = parsed?.systems ?? [];

    const output: Record<string, unknown> = {};
    const pendingApprovals: PendingApproval[] = [];

    for (const system of systems) {
      // Evaluate optional system condition
      if (system.condition) {
        const condResult = await this.evalExpression(system.condition, inputs, output, strictExpressions);
        if (!condResult) continue;
      }

      // Query-based execution — run effects per matching entity
      if (system.query && system.query.length > 0 && !entityStore) {
        this.logger.warn(`System "${system.name ?? '(unnamed)'}" has a query but no EntityStore — running globally`);
      }
      if (system.query && system.query.length > 0 && entityStore) {
        const entities = entityStore.queryEntities(system.query);
        for (const entity of entities) {
          const entityInput = { ...inputs, entity_id: entity.id, entity: entity.components };
          for (const effect of system.effects ?? []) {
          await this.processEffect(effect, { input: entityInput, output, pendingApprovals, sessionCtx, entityStore, strictExpressions });
          }
        }
      } else {
        // Global execution — no entity context
        for (const effect of system.effects ?? []) {
          await this.processEffect(effect, { input: inputs, output, pendingApprovals, sessionCtx, entityStore, strictExpressions });
        }
      }
    }

    return { output, pendingApprovals, entities: entityStore?.getAllEntities() ?? [] };
  }

  private async processEffect(
    effect: RawEffect,
    ctx: EffectRunContext,
  ): Promise<void> {
    const { input, output, entityStore } = ctx;
    // assign: { target, expression }
    if ('assign' in effect) {
      const { target, expression } = (effect as AssignEffect).assign;
      const value = await this.evalExpression(expression, input, output, ctx.strictExpressions);
      this.setPath(output, target.replace(/^output\./, ''), value);
      return;
    }

    // { type: 'set', target, value }
    if ('type' in effect && (effect as SetEffect).type === 'set') {
      const { target, value } = effect as SetEffect;
      this.setPath(output, target.replace(/^output\./, ''), value);
      return;
    }

    // if: { condition, then, else? }
    if ('if' in effect) {
      const { condition, then: thenBranch, else: elseBranch } = (effect as IfEffect).if;
      const condResult = await this.evalExpression(condition, input, output, ctx.strictExpressions);
      const branch = condResult ? thenBranch : (elseBranch ?? []);
      for (const e of branch) {
        await this.processEffect(e, ctx);
      }
      return;
    }

    // call_native: { system, args?, output? }
    if ('call_native' in effect) {
      await this.processCallNative(effect as CallNativeEffect, ctx);
      return;
    }

    // ─── ECS effects (require entityStore) ────────────────────────────────

    // create_entity: { id, components? }
    if ('create_entity' in effect) {
      if (!entityStore) {
        this.logger.warn('create_entity effect skipped — no EntityStore available');
        return;
      }
      const { id, components = {} } = (effect as CreateEntityEffect).create_entity;
      entityStore.createEntity(id);
      for (const [component, fields] of Object.entries(components)) {
        // Always initialize the component namespace (even when fields is empty {})
        // so queryEntities() can find entities by component name.
        const entity = entityStore.getEntity(id);
        if (entity && !entity.components[component]) {
          entity.components[component] = {};
        }
        for (const [field, rawValue] of Object.entries(fields as Record<string, unknown>)) {
          const value = typeof rawValue === 'string'
            ? await this.evalExpression(rawValue, input, output, ctx.strictExpressions)
            : rawValue;
          entityStore.setComponentField(id, component, field, value);
        }
      }
      return;
    }

    // delete_entity: { id }
    if ('delete_entity' in effect) {
      if (!entityStore) {
        this.logger.warn('delete_entity effect skipped — no EntityStore available');
        return;
      }
      entityStore.deleteEntity((effect as DeleteEntityEffect).delete_entity.id);
      return;
    }

    // set_field: { entity_id, component, field, value }
    if ('set_field' in effect) {
      if (!entityStore) {
        this.logger.warn('set_field effect skipped — no EntityStore available');
        return;
      }
      const { entity_id: rawEntityId, component, field, value: rawValue } = (effect as SetFieldEffect).set_field;
      // entity_id may reference a query-loop variable (string expression); fallback to raw string if eval yields nothing
      const entity_id = typeof rawEntityId === 'string'
        ? String((await this.evalExpression(rawEntityId, input, output)) ?? rawEntityId)
        : String(rawEntityId);
      const value = typeof rawValue === 'string'
        ? await this.evalExpression(rawValue, input, output, ctx.strictExpressions)
        : rawValue;
      try {
        entityStore.setComponentField(entity_id, component, field, value);
      } catch (err) {
        this.logger.warn(`set_field: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    this.logger.debug(`Unknown effect type: ${JSON.stringify(effect)}`);
  }

  private async processCallNative(
    effect: CallNativeEffect,
    ctx: EffectRunContext,
  ): Promise<void> {
    const { input, output, pendingApprovals, sessionCtx } = ctx;
    const { system, args: rawArgs = {}, output: outputPath } = effect.call_native;

    // Resolve arg expressions
    const resolvedArgs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawArgs)) {
      resolvedArgs[k] =
        typeof v === 'string' ? await this.evalExpression(v, input, output, ctx.strictExpressions) : v;
    }

    let executeResult: { result: unknown; approval_required: boolean };
    try {
      executeResult = await this.nativeRegistry.execute(system, resolvedArgs, sessionCtx);
    } catch (err) {
      this.logger.error(`call_native "${system}" failed: ${err instanceof Error ? err.message : String(err)}`, err);
      void this.audit.log({
        sessionId: sessionCtx.sessionId,
        type: 'raapp_native_call',
        label: `raapp:call_native ${system} ERROR`,
        data: {
          domain: 'raapp',
          eventType: 'raapp_native_call_error',
          system,
          args: resolvedArgs,
          error: err instanceof Error ? err.message : String(err),
        },
      });
      if (outputPath) {
        this.setPath(output, outputPath.replace(/^output\./, ''), {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    void this.audit.log({
      sessionId: sessionCtx.sessionId,
      type: 'raapp_native_call',
      label: `raapp:call_native ${system}`,
      data: {
        domain: 'raapp',
        eventType: executeResult.approval_required ? 'raapp_native_call_pending' : 'raapp_native_call_executed',
        system,
        args: resolvedArgs,
        approval_required: executeResult.approval_required,
      },
    });

    if (executeResult.approval_required) {
      const nativeSystem = this.nativeRegistry.get(system);
      pendingApprovals.push({
        id: nanoid(),
        system,
        args: resolvedArgs,
        outputPath,
        displayLabel: nativeSystem?.description ?? system,
      });
      return;
    }

    if (outputPath) {
      this.setPath(output, outputPath.replace(/^output\./, ''), executeResult.result);
    }
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /**
   * Evaluate a JS expression in the guest engine (docs/spec/raapp-script-sandbox.md).
   *
   * The expression sees copies of:
   * - `input`, `output` — standard pipeline data
   * - `entity_id`, `entity` — present when evaluating inside a query loop
   * - Math helpers: `floor`, `ceil`, `round`, `abs`, `min`, `max`, `sqrt`,
   *   `pow`, `random(min?, max?)`, `lerp(a, b, t)`, `Math`
   * What it changes in place (`output.list.push(1)`) is copied back.
   *
   * Stored app runs stop on a failed expression. Preview callers may inspect partial output.
   */
  private async evalExpression(
    expression: string,
    input: Record<string, unknown>,
    output: Record<string, unknown>,
    strict = false,
  ): Promise<unknown> {
    const { entity } = input;
    const scope: Record<string, unknown> = { input, output, entity_id: input['entity_id'], entity };
    try {
      const { value, globals } = await guestScripts.run({
        helpers: EXPRESSION_HELPERS,
        code: `(${expression})`,
        globals: scope,
        timeoutMs: this.expressionTimeoutMs,
      });
      for (const name of ['input', 'output', 'entity']) {
        if (globals && isRecord(globals[name]) && isRecord(scope[name])) replaceContents(scope[name], globals[name]);
      }
      if (globals && entity !== undefined) input['entity'] = entity; // still the stored entity, not the copy
      return value;
    } catch (err) {
      if (strict) throw new Error('RA-App system expression failed. Check the app definition and inputs.', { cause: err });
      this.logger.warn(
        `Expression eval failed: "${expression}" — ${err instanceof Error ? err.message : String(err)}`,
      );
      return undefined;
    }
  }

  /**
   * Set a value at a dot-path in an object, creating intermediate keys.
   * E.g. `setPath(obj, 'a.b.c', 1)` → `obj.a.b.c = 1`
   */
  private setPath(
    obj: Record<string, unknown>,
    dotPath: string,
    value: unknown,
  ): void {
    const parts = dotPath.split('.');
    assertSafeKeys(...parts);
    let current: Record<string, unknown> = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (typeof current[part] !== 'object' || current[part] === null) {
        current[part] = {};
      }
      current = current[part] as Record<string, unknown>;
    }
    current[parts[parts.length - 1]] = value;
  }
}
