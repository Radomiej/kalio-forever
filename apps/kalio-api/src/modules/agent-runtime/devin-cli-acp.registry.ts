import { Injectable, OnModuleDestroy } from '@nestjs/common';
import type { DevinCliIntegrationStatus } from './devin-cli-acp.host';
import { DevinAcpHost } from './devin-cli-acp.host';
import { captureExecutionCurrent, type ExecutionCurrentCheck } from './devin-cli-acp.execution-guard';
import { DEFAULT_DEVIN_NATIVE_TOOLS_POLICY, DEVIN_NATIVE_TOOL_CATEGORIES, type DevinNativeToolsPolicy } from './devin-native-tools';
import { DevinCliProbeService } from './devin-cli-probe.service';

@Injectable()
export class DevinAcpHostRegistry implements OnModuleDestroy {
  private readonly hosts = new Map<string, DevinAcpHost>();
  private resetPromise?: Promise<void>;

  constructor(private readonly probes: DevinCliProbeService) {}

  async get(model: string, scopeKey?: string, nativePolicy: DevinNativeToolsPolicy = DEFAULT_DEVIN_NATIVE_TOOLS_POLICY, assertExecutionCurrent?: ExecutionCurrentCheck): Promise<DevinAcpHost> {
    const check = captureExecutionCurrent(assertExecutionCurrent); check?.();
    if (this.resetPromise) await this.resetPromise;
    check?.();
    const normalizedModel = model.trim();
    if (!normalizedModel) throw new Error('Devin CLI model is required.');
    const key = scopeKey?.trim() ? `${normalizedModel}\u0000${scopeKey.trim()}` : normalizedModel;
    const existing = this.hosts.get(key);
    if (existing) {
      if (DEVIN_NATIVE_TOOL_CATEGORIES.some(category => existing.nativePolicy[category] !== nativePolicy[category])) {
        throw new Error('Devin native tool policy changed; reset the Devin host before continuing.');
      }
      return existing;
    }
    const host = new DevinAcpHost(normalizedModel, Object.freeze({ ...nativePolicy }));
    this.hosts.set(key, host);
    return host;
  }

  reset(): Promise<void> {
    if (!this.resetPromise) {
      this.resetPromise = this.resetNow().finally(() => { this.resetPromise = undefined; });
    }
    return this.resetPromise;
  }

  /** Retire only the failed Kalio branch's host; closure is a process/stdio barrier. */
  async retireSession(sessionId: string): Promise<boolean> {
    const entries = [...this.hosts.entries()].filter(([key]) => key.endsWith(`\u0000${sessionId}`));
    if (entries.length === 0) return false;
    for (const [key, host] of entries) {
      await host.close();
      if (this.hosts.get(key) === host) this.hosts.delete(key);
    }
    return true;
  }

  private async resetNow(): Promise<void> {
    const results = await Promise.allSettled([...this.hosts.entries()].map(async ([key, host]) => {
      await host.close();
      if (this.hosts.get(key) === host) this.hosts.delete(key);
    }));
    const errors = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (errors.length) throw new AggregateError(errors.map((result) => result.reason), 'Devin ACP reset failed.');
  }

  async getStatus(refresh = false): Promise<DevinCliIntegrationStatus> {
    const probe = await this.probes.getStatus(refresh);
    return {
      ...probe,
      hostCount: this.hosts.size,
      hosts: [...this.hosts.values()].map((host) => host.getStatus()),
    };
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([...this.hosts.values()].map((host) => host.close()));
  }
}

