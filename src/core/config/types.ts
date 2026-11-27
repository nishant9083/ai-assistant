import type { ModelCapabilities } from '../providers/types';

/** Host-independent configuration. Hosts map their own settings onto this shape. */
export interface CoreConfig {
  providers: {
    ollama: { baseUrl: string };
  };
  models: {
    /** model used for chat / agent */
    chat: string;
    /** model for inline completions; empty = use chat model */
    completion: string;
    /** small model for titles, summaries, risk classification; empty = use chat model */
    utility: string;
    /** manual capability overrides per model id */
    overrides: Record<string, Partial<ModelCapabilities>>;
  };
  chat: {
    temperature: number;
    /** show reasoning of thinking models */
    showThinking: boolean;
  };
  context: {
    /** 0 = automatic (based on model + hardware) */
    maxContextTokens: number;
  };
  history: {
    maxSessions: number;
  };
  inline: {
    enabled: boolean;
    debounceMs: number;
  };
}

export const DEFAULT_CONFIG: CoreConfig = {
  providers: { ollama: { baseUrl: 'http://localhost:11434' } },
  models: { chat: '', completion: '', utility: '', overrides: {} },
  chat: { temperature: 0.4, showThinking: true },
  context: { maxContextTokens: 0 },
  history: { maxSessions: 100 },
  inline: { enabled: true, debounceMs: 350 },
};

export interface ConfigSource {
  get(): CoreConfig;
  onDidChange(listener: (cfg: CoreConfig) => void): { dispose(): void };
}
