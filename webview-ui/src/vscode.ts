import type { FromWebview, ToWebview } from '../../src/core/protocol/webview';

interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

const api: VsCodeApi =
  typeof acquireVsCodeApi === 'function'
    ? acquireVsCodeApi()
    : { postMessage: m => console.log('[post]', m), getState: () => undefined, setState: () => undefined };

export function post(msg: FromWebview): void {
  api.postMessage(msg);
}

export function onMessage(handler: (msg: ToWebview) => void): () => void {
  const listener = (e: MessageEvent<ToWebview>) => handler(e.data);
  window.addEventListener('message', listener);
  return () => window.removeEventListener('message', listener);
}

/** Small persisted UI state (survives webview reloads). */
export function getUiState<T>(): T | undefined {
  return api.getState<T>();
}
export function setUiState<T>(s: T): void {
  api.setState(s);
}
