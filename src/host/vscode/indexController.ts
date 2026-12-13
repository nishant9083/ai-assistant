/**
 * The workspace index in VS Code: off by default and switched on per workspace (remembered in the
 * workspace's own storage, not in settings.json). Runs the indexer when an embedding model is
 * installed, feeds it file changes, and asks before indexing a very large workspace.
 */
import * as path from 'path';
import * as vscode from 'vscode';
import { Embedder } from '../../core/index/embedder';
import { DEFAULT_MAX_FILE_BYTES, FileSelection } from '../../core/index/files';
import { IndexStatus, WorkspaceIndexer } from '../../core/index/indexer';
import type { SearchHit, SearchOptions } from '../../core/index/search';
import { IndexStore } from '../../core/index/store';
import type { CodebaseSearch } from '../../core/host';
import type { ChatController } from './chatController';
import type { VsCodeHost } from './vscodeHost';

const ENABLED_KEY = 'codepilot.index.enabled';

export type IndexView =
  | { kind: 'off' }
  | { kind: 'no-folder' }
  /** enabled, but no embedding model is installed */
  | { kind: 'no-model' }
  | { kind: 'on'; model: string; status: IndexStatus };

export class IndexController implements vscode.Disposable, CodebaseSearch {
  private indexer: WorkspaceIndexer | undefined;
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [];
  private asked = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly host: VsCodeHost,
    private readonly chat: ChatController
  ) {
    // the agent searches through the host (semantic_search, @codebase)
    host.codebase = this;
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    this.disposables.push(
      watcher,
      this.emitter,
      watcher.onDidCreate(u => this.indexer?.fileChanged(u.fsPath)),
      watcher.onDidChange(u => this.indexer?.fileChanged(u.fsPath)),
      watcher.onDidDelete(u => this.indexer?.fileDeleted(u.fsPath)),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('ai-assistant.index') || e.affectsConfiguration('ai-assistant.models.embedding')) {
          this.restart();
        }
      }),
      // models refreshed (e.g. an embedding model was just downloaded, or the server changed)
      chat.onDidChangeState(() => {
        if (this.enabled && this.chat.embeddingModel !== this.indexer?.model) {
          this.restart();
        }
      })
    );
  }

  get enabled(): boolean {
    return this.context.workspaceState.get<boolean>(ENABLED_KEY, false);
  }

  get view(): IndexView {
    if (!this.enabled) {
      return { kind: 'off' };
    }
    if (!this.host.workspaceRoot()) {
      return { kind: 'no-folder' };
    }
    if (!this.indexer) {
      return { kind: 'no-model' };
    }
    return { kind: 'on', model: this.indexer.model, status: this.indexer.status };
  }

  /** CodebaseSearch: searchable while the index has content, also during the first pass. */
  state(): { available: boolean; note?: string } {
    const ix = this.indexer;
    if (!ix?.searchable) {
      return { available: false, note: this.enabled ? 'the index is not built yet' : 'the workspace index is off' };
    }
    const s = ix.status;
    if (s.state === 'indexing' || s.state === 'scanning') {
      const progress = s.state === 'indexing' && s.total ? ` (${Math.floor((s.done / s.total) * 100)}%)` : '';
      return { available: true, note: `the index is still being built${progress}: recently added files may be missing` };
    }
    return { available: true };
  }

  search(query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchHit[]> {
    return this.indexer?.search(query, opts, signal) ?? Promise.resolve([]);
  }

  /** The running indexer (for search), if any. */
  get current(): WorkspaceIndexer | undefined {
    return this.indexer;
  }

  private get dir(): string {
    return path.join(this.host.storageDir(), 'index', this.host.workspaceId() ?? 'default');
  }

  private selection(): FileSelection {
    const c = vscode.workspace.getConfiguration('ai-assistant.index');
    return {
      extraIgnores: this.host.extraIgnores(),
      exclude: c.get<string[]>('exclude') ?? [],
      maxFileBytes: Math.max(1, c.get<number>('maxFileSizeKb') ?? DEFAULT_MAX_FILE_BYTES / 1024) * 1024,
    };
  }

  async setEnabled(on: boolean): Promise<void> {
    await this.context.workspaceState.update(ENABLED_KEY, on);
    this.restart();
  }

  /** Delete the index and build it again. */
  async rebuild(): Promise<void> {
    this.stop();
    await IndexStore.remove(this.dir);
    this.restart();
  }

  /** Start (or stop) the indexer to match the current state. */
  restart(): void {
    this.stop();
    const root = this.host.workspaceRoot();
    const model = this.chat.embeddingModel;
    if (this.enabled && root && model) {
      const indexer = new WorkspaceIndexer({
        root,
        dir: this.dir,
        embedder: new Embedder(() => this.chat.llm, model),
        selection: () => this.selection(),
        isBusy: () => this.chat.busy,
        log: this.host.log,
        readText: abs => this.host.readText(abs),
      });
      this.indexer = indexer;
      indexer.onStatus(s => {
        this.emitter.fire();
        if (s.state === 'confirm') {
          void this.askLarge(indexer, s.files);
        }
      });
      this.host.log.info(`Workspace index: on, with ${model}`);
      void indexer.start();
    }
    this.emitter.fire();
  }

  private async askLarge(indexer: WorkspaceIndexer, files: number): Promise<void> {
    if (this.asked) {
      return;
    }
    this.asked = true;
    const pick = await vscode.window.showInformationMessage(
      `CodePilot: this workspace has ${files.toLocaleString()} files to index for semantic search. Indexing runs in the background with your embedding model and can take a while.`,
      'Index them',
      'Turn index off'
    );
    if (pick === 'Index them') {
      await indexer.confirmLarge();
    } else if (pick === 'Turn index off') {
      await this.setEnabled(false);
    }
  }

  private stop(): void {
    this.indexer?.dispose();
    this.indexer = undefined;
  }

  dispose(): void {
    this.stop();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
