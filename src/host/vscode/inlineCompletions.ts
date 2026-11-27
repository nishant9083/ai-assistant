import * as vscode from 'vscode';
import type { ChatController } from './chatController';
import type { VsCodeConfigSource } from './config';

const PREFIX_CHARS = 3000;
const SUFFIX_CHARS = 1000;

/**
 * Inline completions. Uses native fill-in-the-middle when the model supports it (`insert`
 * capability), otherwise an instruction prompt. Debounced and cancellable.
 * (Full rewrite with caching and multi-line heuristics is planned for Phase 5.)
 */
export class InlineCompletionProvider implements vscode.InlineCompletionItemProvider {
  private running: AbortController | undefined;

  constructor(
    private readonly controller: ChatController,
    private readonly config: VsCodeConfigSource
  ) {}

  async provideInlineCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
    _context: vscode.InlineCompletionContext,
    token: vscode.CancellationToken
  ): Promise<vscode.InlineCompletionItem[] | null> {
    const cfg = this.config.get();
    if (!cfg.inline.enabled || this.controller.connectionState.status !== 'connected') {
      return null;
    }
    const model = cfg.models.completion || cfg.models.chat;
    if (!model) {
      return null;
    }
    const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
    if (linePrefix.trim().length < 2) {
      return null;
    }

    await new Promise(r => setTimeout(r, cfg.inline.debounceMs));
    if (token.isCancellationRequested) {
      return null;
    }

    this.running?.abort();
    const abort = new AbortController();
    this.running = abort;
    const sub = token.onCancellationRequested(() => abort.abort());

    try {
      const provider = this.controller.getProvider();
      if (!provider.generate) {
        return null;
      }
      const offset = document.offsetAt(position);
      const text = document.getText();
      const prefix = text.slice(Math.max(0, offset - PREFIX_CHARS), offset);
      const suffix = text.slice(offset, offset + SUFFIX_CHARS);
      const caps = await this.controller.capabilities.get(model, abort.signal);
      // same num_ctx as chat: a different value would force Ollama to reload the model
      const numCtx = this.controller.capabilities.effectiveContext(model);
      const options = { temperature: 0.1, maxTokens: 128, numCtx, think: caps?.thinking ? false : undefined };

      let completion: string;
      if (caps?.insert) {
        completion = await provider.generate({ model, prompt: prefix, suffix, options }, abort.signal);
      } else {
        completion = await provider.generate(
          {
            model,
            system:
              'You are a code completion engine. Output ONLY the code that should be inserted at <CURSOR>. ' +
              'No explanations, no markdown fences, do not repeat code that is already there.',
            prompt: `File: ${vscode.workspace.asRelativePath(document.uri)} (${document.languageId})\n\n${prefix}<CURSOR>${suffix}`,
            options: { ...options, stop: ['\n\n\n'] },
          },
          abort.signal
        );
      }
      completion = clean(completion);
      if (!completion.trim() || token.isCancellationRequested) {
        return null;
      }
      return [new vscode.InlineCompletionItem(completion, new vscode.Range(position, position))];
    } catch {
      return null;
    } finally {
      sub.dispose();
      if (this.running === abort) {
        this.running = undefined;
      }
    }
  }
}

function clean(text: string): string {
  const fence = /^\s*```[\w-]*\n([\s\S]*?)(\n```\s*)?$/.exec(text);
  if (fence) {
    text = fence[1];
  }
  return text.replace(/<CURSOR>/g, '');
}
