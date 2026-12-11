import type { CodexAppServerConnection, CodexServerNotification } from './codex-app-server.host';

/** outputSchema constrains agentMessage.text; it does not add a separate JSON response field. */
export class CodexStructuredOutputCollector {
  private finalText: string | undefined;
  private completed = false;

  constructor(private enabled: boolean) {}

  disable(): void {
    this.enabled = false;
    this.finalText = undefined;
  }

  collect(notification: CodexServerNotification): void {
    if (!this.enabled || !isRecord(notification.params)) return;
    const params = notification.params;
    if (notification.method === 'item/completed') this.collectItem(params['item']);
    if (notification.method === 'turn/completed' && isRecord(params['turn'])) {
      this.completed = params['turn']['status'] === 'completed' && params['turn']['error'] == null;
      const items = params['turn']['items'];
      if (Array.isArray(items)) items.forEach(item => this.collectItem(item));
    }
  }

  value(): unknown {
    if (!this.enabled || !this.completed || this.finalText === undefined) return undefined;
    // Parse only the complete schema-bound final message, never deltas or commentary.
    try {
      return JSON.parse(this.finalText) as unknown;
    } catch (error: unknown) {
      throw new Error('CODEX_STRUCTURED_OUTPUT_INVALID', { cause: error });
    }
  }

  private collectItem(item: unknown): void {
    if (!isRecord(item) || item['type'] !== 'agentMessage' || typeof item['text'] !== 'string') return;
    if (item['phase'] !== undefined && item['phase'] !== null && item['phase'] !== 'final_answer') return;
    this.finalText = item['text'];
  }
}

export async function startCodexTurn(
  connection: CodexAppServerConnection,
  params: Record<string, unknown>,
  onSchemaUnsupported: () => void,
  signal?: AbortSignal,
): Promise<unknown> {
  try {
    return await connection.request('turn/start', params);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : '';
    if (signal?.aborted || params['outputSchema'] === undefined || !/unknown field\s+[`'"]?outputSchema\b|(?:unsupported|unrecognized) (?:field|parameter)\s+[`'"]?outputSchema\b|\boutputSchema\b.{0,8}(?:is )?not supported/i.test(message)) {
      throw error;
    }
    // TODO: legacy fallback - older app servers can reject outputSchema before starting a turn.
    // Retry only that explicit protocol rejection, never schema/provider/transport failures.
    onSchemaUnsupported();
    const legacyParams = { ...params };
    delete legacyParams['outputSchema'];
    return connection.request('turn/start', legacyParams);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
