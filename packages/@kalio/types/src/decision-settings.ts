/** Typed Decisions API settings, independent of the conversational LLM provider. */
export interface DecisionSettings {
  provider: 'openrouter' | 'typesafe' | 'openai' | 'local' | 'custom';
  model: string;
  credentialId: string | null;
  /** Full POST URL for `custom` Jev-compatible servers; base or full chat-completions URL for `local`. */
  endpoint: string;
}

export interface DecisionConnection {
  endpoint: string;
  model: string;
  apiKey: string;
  /** `jev` = native typed Decisions API; `chat` = OpenAI-compatible chat completions (OpenAI, local servers). */
  protocol?: 'jev' | 'chat';
}

export const DECISION_SETTINGS = 'DECISION_SETTINGS';

export interface DecisionSettingsPort {
  getConfig(): Promise<DecisionSettings>;
  updateConfig(config: DecisionSettings): Promise<DecisionSettings>;
  resolve(): Promise<DecisionConnection>;
}
