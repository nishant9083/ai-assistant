/**
 * Connects requests from the agent (approvals, questions) with whichever UI answers them
 * (webview card, native chat, CLI prompt). A request is settled by `resolve`, or with the
 * cancel value when the turn's signal aborts.
 */
export class RequestBroker<Req extends { id: string; sessionId: string }, Res> {
  private pending = new Map<string, { request: Req; resolve: (r: Res) => void }>();
  private listeners = new Set<() => void>();

  constructor(private readonly onCancel: () => Res) {}

  request(req: Req, signal: AbortSignal): Promise<Res> {
    return new Promise(resolve => {
      if (signal.aborted) {
        resolve(this.onCancel());
        return;
      }
      const done = (r: Res) => {
        if (this.pending.delete(req.id)) {
          signal.removeEventListener('abort', onAbort);
          resolve(r);
          this.changed();
        }
      };
      const onAbort = () => done(this.onCancel());
      signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(req.id, { request: req, resolve: done });
      this.changed();
    });
  }

  resolve(id: string, response: Res): boolean {
    const p = this.pending.get(id);
    if (!p) {
      return false;
    }
    p.resolve(response);
    return true;
  }

  list(sessionId?: string): Req[] {
    return [...this.pending.values()].map(p => p.request).filter(r => !sessionId || r.sessionId === sessionId);
  }

  onDidChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed(): void {
    this.listeners.forEach(fn => fn());
  }
}
