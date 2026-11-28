import type { ModelCapabilities } from '../providers/types';

export type Processor = 'gpu' | 'mixed' | 'cpu' | 'remote' | 'unknown';

export interface RuntimeProfile {
  processor: Processor;
  /** rolling average generation speed */
  tokensPerSecond?: number;
}

export type ChatMode = 'ask' | 'plan' | 'agent';

export interface ModeAvailability {
  mode: ChatMode;
  available: boolean;
  reason?: string;
  /** available only through experimental prompt-based tool calling */
  compat?: boolean;
}

/** Everything the UI needs to show about a model. */
export interface ModelSummary {
  id: string;
  provider: string;
  sizeBytes?: number;
  capabilities?: ModelCapabilities;
  runtime: RuntimeProfile;
  /** context window CodePilot will request */
  effectiveContext: number;
  /** what automatic sizing would choose (shown as "Auto" in the picker) */
  autoContext: number;
  /** context size the user set for this model, if any */
  contextOverride?: number;
  modes: ModeAvailability[];
}

export interface SessionMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  workspaceId?: string;
  model?: string;
  messageCount: number;
}
