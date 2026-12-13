import * as vscode from 'vscode';
import type { ChatController } from './chatController';
import type { VsCodeConfigSource } from './config';
import { cleanCompletion, trimSuffixOverlap } from '../../core/util/completion';

const PREFIX_CHARS = 4000;
const SUFFIX_CHARS = 1500;
const CACHE_SIZE = 50;

interface CacheEntry {
  /** document text before the cursor when the completion was produced (tail) */
  prefix: string;
  completion: string;
}

/**
 * Inline completions: native fill-in-the-middle for models with the `insert` capability,
 * an instruction prompt otherwise. Debounced (scaled to model speed), cancellable, cached so
 * that typing through a suggestion doesn't trigger new requests.
 */
export class InlineCompletionProvider implements vscode.InlineCompletionItemProvider, vscode.Disposable {
  private running: AbortController | undefined;
  private cache: CacheEntry[] = [];
  private readonly status = vscode.window.createStatusBarItem('codepilot.inline', vscode.StatusBarAlignment.Right, 99);

  constructor(
    private readonly controller: ChatController,
    private readonly config: VsCodeConfigSource
  ) {
    this.status.text = '$(loading~spin)';
    this.status.tooltip = 'CodePilot is generating a suggestion';
  }

  dispose(): void {
    this.status.dispose();
  }

  private fromCache(prefixTail: string): string | undefined {
    for (let i = this.cache.length - 1; i >= 0; i--) {
      const e = this.cache[i];
      if (prefixTail.startsWith(e.prefix)) {
        const typed = prefixTail.slice(e.prefix.length);
        if (typed.length < e.completion.length && e.completion.startsWith(typed)) {
          return e.completion.slice(typed.length);
        }
      }
    }
    return undefined;
  }

  async provideInlineCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
    context: vscode.InlineCompletionContext,
    token: vscode.CancellationToken
  ): Promise<vscode.InlineCompletionItem[] | null> {
    const cfg = this.config.get();
    if (!cfg.inline.enabled || this.controller.connectionState.status !== 'connected') {
      return null;
    }
    if (!vscode.workspace.getConfiguration('editor', document).get<boolean>('inlineSuggest.enabled', true)) {
      return null;
    }
    if (document.uri.scheme !== 'file' && document.uri.scheme !== 'untitled') {
      return null;
    }
    const model = cfg.models.completion || cfg.models.chat;
    if (!model) {
      return null;
    }

    const line = document.lineAt(position.line).text;
    const linePrefix = line.slice(0, position.character);
    const lineSuffix = line.slice(position.character);
    // don't complete in the middle of a word / expression
    if (lineSuffix.trim() && !/^[\s)\]}>"'`;,]*$/.test(lineSuffix)) {
      return null;
    }
    const automatic = context.triggerKind === vscode.InlineCompletionTriggerKind.Automatic;
    if (automatic && !linePrefix.trim() && position.line > 0 && !document.lineAt(position.line - 1).text.trim()) {
      return null; // two blank lines: user is not mid-thought
    }

    const offset = document.offsetAt(position);
    const text = document.getText();
    const prefix = text.slice(Math.max(0, offset - PREFIX_CHARS), offset);
    const suffix = text.slice(offset, offset + SUFFIX_CHARS);
    const cacheKey = prefix.slice(-400);

    const cached = this.fromCache(cacheKey);
    if (cached) {
      return [new vscode.InlineCompletionItem(cached, new vscode.Range(position, position))];
    }

    // debounce, scaled to how fast the model is
    const speed = this.controller.capabilities.runtimeOf(model).tokensPerSecond ?? 30;
    const debounce = automatic ? cfg.inline.debounceMs * (speed < 10 ? 2 : 1) : 0;
    await new Promise(r => setTimeout(r, debounce));
    if (token.isCancellationRequested) {
      return null;
    }

    this.running?.abort();
    const abort = new AbortController();
    this.running = abort;
    const sub = token.onCancellationRequested(() => abort.abort());
    const timer = setTimeout(() => this.status.show(), 400);

    try {
      const provider = this.controller.getProvider();
      if (!provider.generate) {
        return null;
      }
      const caps = await this.controller.capabilities.get(model, abort.signal);
      // multi-line when starting a new block / an empty line, otherwise finish the current line
      const multiline = !linePrefix.trim() || /[{([:]\s*$/.test(linePrefix) || /=>\s*$/.test(linePrefix);
      const options = {
        temperature: 0.1,
        maxTokens: multiline ? 192 : 64,
        // same num_ctx as chat: a different value would force Ollama to reload the model
        numCtx: this.controller.capabilities.effectiveContext(model),
        think: caps?.thinking ? false : undefined,
        stop: multiline ? ['\n\n\n', '\r\n\r\n\r\n'] : ['\n', '\r\n'],
      };

      let completion: string;
      if (caps?.insert) {
        completion = await provider.generate({ model, prompt: prefix, suffix, options }, abort.signal);
      } else {
        completion = await provider.generate(
          {
            model,
            system:
              'You are a code completion engine. Output ONLY the code to insert at <CURSOR> — no explanations, no markdown, ' +
              `no code that already exists before or after the cursor.${multiline ? '' : ' Complete only the current line.'}`,
            prompt: `File: ${vscode.workspace.asRelativePath(document.uri)} (${document.languageId})\n\n${prefix}<CURSOR>${suffix}`,
            options,
          },
          abort.signal
        );
      }
      completion = trimSuffixOverlap(cleanCompletion(completion, linePrefix), suffix);
      if (!completion.trim() || token.isCancellationRequested) {
        return null;
      }
      this.cache.push({ prefix: cacheKey, completion });
      if (this.cache.length > CACHE_SIZE) {
        this.cache.shift();
      }
      return [new vscode.InlineCompletionItem(completion, new vscode.Range(position, position))];
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      this.status.hide();
      sub.dispose();
      if (this.running === abort) {
        this.running = undefined;
      }
    }
  }
}
