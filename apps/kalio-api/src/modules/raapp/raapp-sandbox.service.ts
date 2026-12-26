import { Injectable, Logger } from '@nestjs/common';
import { guestScripts } from './guest-script-engine';

const SANDBOX_TIMEOUT_MS = 5000;

@Injectable()
export class RAAppSandboxService {
  private readonly logger = new Logger(RAAppSandboxService.name);

  async execute(code: string): Promise<string> {
    try {
      const { value } = await guestScripts.run({
        code: `String((function() { ${code} })() ?? '')`,
        timeoutMs: SANDBOX_TIMEOUT_MS,
      });
      return String(value);
    } catch (err) {
      this.logger.error('[Sandbox] Execution error', err);
      throw err;
    }
  }
}
