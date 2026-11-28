import * as path from 'path';
import * as vscode from 'vscode';
import type { AttachmentPart, ImagePart } from '../../core/protocol/messages';
import type { AttachmentRef, MentionItem } from '../../core/protocol/webview';
import { loadIgnore, toPosix, walk } from '../../core/tools/fsutil';
import type { VsCodeHost } from './vscodeHost';

function clip(text: string, max: number): { content: string; truncated: boolean } {
  if (text.length <= max) {
    return { content: text, truncated: false };
  }
  return { content: `${text.slice(0, max)}\n… [truncated, ${text.length - max} more characters]`, truncated: true };
}

/** Turn composer attachments into message parts. `budgetChars` limits the total text size. */
export async function resolveAttachments(
  refs: AttachmentRef[],
  host: VsCodeHost,
  budgetChars: number
): Promise<{ parts: (AttachmentPart | ImagePart)[]; errors: string[] }> {
  const parts: (AttachmentPart | ImagePart)[] = [];
  const errors: string[] = [];
  const root = host.workspaceRoot();
  const textRefs = refs.filter(r => r.kind !== 'image').length || 1;
  const perItem = Math.max(2000, Math.floor(budgetChars / textRefs));

  for (const ref of refs) {
    try {
      switch (ref.kind) {
        case 'image':
          parts.push({ type: 'image', mimeType: ref.mimeType, data: ref.data });
          break;
        case 'file': {
          const abs = path.isAbsolute(ref.path) ? ref.path : path.resolve(root ?? '', ref.path);
          const text = await host.readText(abs);
          if (text === undefined) {
            errors.push(`File not found: ${ref.path}`);
            break;
          }
          if (text.slice(0, 8000).includes('\u0000')) {
            errors.push(`${ref.path} looks like a binary file and was not attached.`);
            break;
          }
          const rel = vscode.workspace.asRelativePath(abs);
          const { content, truncated } = clip(text, perItem);
          parts.push({ type: 'attachment', kind: 'file', label: path.basename(abs), path: rel, content, truncated });
          break;
        }
        case 'folder': {
          const abs = path.isAbsolute(ref.path) ? ref.path : path.resolve(root ?? '', ref.path);
          const base = root ?? path.dirname(abs);
          const { entries, truncated } = await walk(base, abs, {
            ignore: await loadIgnore(base, host.extraIgnores()),
            limit: 400,
            maxDepth: 3,
          });
          const rel = toPosix(path.relative(base, abs)) || '.';
          const listing = entries.map(e => (rel === '.' ? e.rel : e.rel.slice(rel.length + 1)) + (e.isDir ? '/' : '')).join('\n');
          const c = clip(`${rel}/\n${listing}${truncated ? '\n… (more entries)' : ''}`, perItem);
          parts.push({ type: 'attachment', kind: 'folder', label: `${path.basename(abs) || rel}/`, path: rel, ...c });
          break;
        }
        case 'selection': {
          const ed = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
          if (!ed) {
            errors.push('No editor is open to take a selection from.');
            break;
          }
          const sel = ed.selection;
          const rel = vscode.workspace.asRelativePath(ed.document.uri);
          const range = sel.isEmpty ? undefined : sel;
          const text = ed.document.getText(range);
          const lines = range ? `${range.start.line + 1}-${range.end.line + 1}` : `1-${ed.document.lineCount}`;
          const c = clip(text, perItem);
          parts.push({
            type: 'attachment',
            kind: 'selection',
            label: `${path.basename(rel)}:${lines}`,
            path: `${rel}:${lines}`,
            content: '```' + ed.document.languageId + '\n' + c.content + '\n```',
            truncated: c.truncated,
          });
          break;
        }
        case 'problems': {
          const diags = (await host.diagnostics(ref.path)).filter(d => d.severity === 'error' || d.severity === 'warning');
          const text = diags.length
            ? diags
                .slice(0, 150)
                .map(d => `${d.path}:${d.line}:${d.column} ${d.severity}: ${d.message}${d.source ? ` (${d.source})` : ''}`)
                .join('\n')
            : 'No errors or warnings.';
          parts.push({
            type: 'attachment',
            kind: 'problems',
            label: `Problems${ref.path ? ` in ${path.basename(ref.path)}` : ''} (${diags.length})`,
            path: ref.path,
            ...clip(text, perItem),
          });
          break;
        }
      }
    } catch (err) {
      errors.push(`Could not attach ${'path' in ref ? ref.path : ref.kind}: ${(err as Error).message}`);
    }
  }
  return { parts, errors };
}

function escapeGlob(s: string): string {
  return s.replace(/[[\]{}()*?!\\]/g, '');
}

/** Candidates for the @-mention popup. */
export async function searchMentions(query: string, host: VsCodeHost): Promise<MentionItem[]> {
  const q = query.trim().toLowerCase();
  const items: MentionItem[] = [];
  const ed = vscode.window.activeTextEditor;
  const specials: MentionItem[] = [];
  if (ed) {
    const rel = vscode.workspace.asRelativePath(ed.document.uri);
    specials.push({
      kind: 'selection',
      label: ed.selection.isEmpty ? 'Current file' : 'Selection',
      detail: ed.selection.isEmpty ? rel : `${rel}:${ed.selection.start.line + 1}-${ed.selection.end.line + 1}`,
    });
  }
  specials.push({ kind: 'problems', label: 'Problems', detail: 'errors and warnings in the workspace' });
  items.push(...specials.filter(s => !q || s.label.toLowerCase().includes(q) || s.kind.includes(q)));

  if (!host.workspaceRoot()) {
    return items;
  }
  const exclude = `{${['**/node_modules/**', '**/.git/**', ...host.extraIgnores().map(g => `**/${g}`)].join(',')}}`;
  let uris: vscode.Uri[];
  if (!q) {
    // recently open files
    uris = vscode.workspace.textDocuments
      .filter(d => d.uri.scheme === 'file')
      .map(d => d.uri)
      .slice(0, 15);
  } else {
    const safe = escapeGlob(q);
    uris = await vscode.workspace.findFiles(`**/*${safe}*`, exclude, 60);
    if (uris.length < 10 && safe.length >= 2) {
      // also match the path, e.g. "core/agent"
      const more = await vscode.workspace.findFiles(`**/*${safe.split('/').join('*/*')}*/**`, exclude, 30);
      uris = [...uris, ...more];
    }
  }
  const files = [...new Set(uris.map(u => vscode.workspace.asRelativePath(u)))];
  const folders = new Set<string>();
  for (const f of files) {
    const dirs = f.split('/').slice(0, -1);
    for (let i = 1; i <= dirs.length; i++) {
      const d = dirs.slice(0, i).join('/');
      if (q && d.toLowerCase().split('/').pop()!.includes(q)) {
        folders.add(d);
      }
    }
  }
  // rank: basename starts with query > basename contains > path contains; shorter first
  const score = (p: string) => {
    const base = p.split('/').pop()!.toLowerCase();
    return (base.startsWith(q) ? 0 : base.includes(q) ? 1 : 2) * 1000 + p.length;
  };
  for (const d of [...folders].sort((a, b) => score(a) - score(b)).slice(0, 5)) {
    items.push({ kind: 'folder', label: `${d.split('/').pop()}/`, path: d, detail: d });
  }
  for (const f of files.sort((a, b) => score(a) - score(b)).slice(0, 30)) {
    items.push({ kind: 'file', label: f.split('/').pop()!, path: f, detail: f });
  }
  return items;
}
