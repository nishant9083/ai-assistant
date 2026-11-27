import type { ApprovalDecision, ApprovalRequest } from '../protocol/permissions';

/**
 * Connects approval requests from the agent with whichever UI answers them
 * (webview card, native chat confirmation, CLI prompt).
 */
export class ApprovalBroker {
  private pending = new Map<string, { request: ApprovalRequest; resolve: (d: ApprovalDecision) => void }>();
  private listeners = new Set<() => void>();

  request(req: ApprovalRequest, signal: AbortSignal): Promise<ApprovalDecision> {
    return new Promise(resolve => {
      const done = (d: ApprovalDecision) => {
        if (this.pending.delete(req.id)) {
          signal.removeEventListener('abort', onAbort);
          resolve(d);
          this.changed();
        }
      };
      const onAbort = () => done({ action: 'deny', feedback: 'Cancelled by the user.' });
      if (signal.aborted) {
        resolve({ action: 'deny', feedback: 'Cancelled by the user.' });
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(req.id, { request: req, resolve: done });
      this.changed();
    });
  }

  resolve(id: string, decision: ApprovalDecision): boolean {
    const p = this.pending.get(id);
    if (!p) {
      return false;
    }
    p.resolve(decision);
    return true;
  }

  list(sessionId?: string): ApprovalRequest[] {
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
