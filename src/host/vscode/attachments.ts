import * as fs from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import { attachFile } from '../../core/context/fileAttachment';
import { findMentions } from '../../core/context/mentions';
import { formatHits } from '../../core/index/search';
import { fileTypeOf } from '../../core/documents/fileType';
import type { AttachmentPart, ImagePart } from '../../core/protocol/messages';
import type { AttachmentRef, MentionItem, PickedFile } from '../../core/protocol/webview';
import { loadIgnore, toPosix, walk } from '../../core/tools/fsutil';
import type { VsCodeHost } from './vscodeHost';

function clip(text: string, max: number): { content: string; truncated: boolean } {
  if (text.length <= max) {
    return { content: text, truncated: false };
  }
  return { content: `${text.slice(0, max)}\n… [truncated, ${text.length - max} more characters]`, truncated: true };
}

export interface ResolveOptions {
  /** the chat's scratch folder: files from outside the workspace are copied there */
  scratchDir?: string;
  /** the model can see images (images and PDF page images are only attached then) */
  vision: boolean;
}

/** Turn composer attachments into message parts. `budgetChars` limits the total text size. */
export async function resolveAttachments(
  refs: AttachmentRef[],
  host: VsCodeHost,
  budgetChars: number,
  opts: ResolveOptions = { vision: false }
): Promise<{ parts: (AttachmentPart | ImagePart)[]; errors: string[] }> {
  const parts: (AttachmentPart | ImagePart)[] = [];
  const errors: string[] = [];
  const root = host.workspaceRoot();
  const textRefs = refs.filter(r => r.kind !== 'image').length || 1;
  const perItem = Math.max(2000, Math.floor(budgetChars / textRefs));

  for (const ref of refs) {
    const mention = ref.mention;
    const start = parts.length;
    try {
      switch (ref.kind) {
        case 'image':
          parts.push({ type: 'image', mimeType: ref.mimeType, data: ref.data, label: ref.name });
          break;
        case 'file': {
          const r = await attachFile(ref.path, {
            workspaceRoot: root,
            scratchDir: opts.scratchDir,
            vision: opts.vision,
            budgetChars: perItem,
            mention,
            readText: abs => host.readText(abs),
          });
          if (r.error) {
            errors.push(r.error);
          }
          parts.push(...r.parts);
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
        case 'codebase': {
          const index = host.codebase;
          const state = index?.state();
          if (!index || !state?.available) {
            errors.push(
              `@codebase needs the workspace index (${state?.note ?? 'it is off'}). Turn it on from the CodePilot status bar menu.`
            );
            break;
          }
          const hits = ref.query.trim() ? await index.search(ref.query, { limit: 8 }, new AbortController().signal) : [];
          const intro = `Search results from the workspace index for the user's message${state.note ? ` (${state.note})` : ''}:`;
          parts.push({
            type: 'attachment',
            kind: 'codebase',
            label: 'Codebase',
            detail: `${hits.length} result${hits.length === 1 ? '' : 's'}`,
            ...clip(
              hits.length ? `${intro}\n\n${formatHits(hits)}` : 'The workspace index found nothing relevant to this message.',
              perItem
            ),
          });
          break;
        }
      }
    } catch (err) {
      errors.push(`Could not attach ${'path' in ref ? ref.path : ref.kind}: ${(err as Error).message}`);
    }
    if (mention) {
      for (const p of parts.slice(start)) {
        if (p.type === 'attachment' || (p.type === 'image' && !p.from)) {
          p.mention = mention;
        }
      }
    }
  }
  return { parts, errors };
}

/**
 * The inline @references in a message that point at something real: an existing file or folder
 * (workspace-relative or absolute), @selection or @problems. Anything else stays plain text.
 */
export async function mentionRefs(text: string, host: VsCodeHost): Promise<AttachmentRef[]> {
  const root = host.workspaceRoot();
  const refs: AttachmentRef[] = [];
  const seen = new Set<string>();
  for (const m of findMentions(text)) {
    if (seen.has(m.target)) {
      continue;
    }
    seen.add(m.target);
    if (m.target === 'selection') {
      if (vscode.window.activeTextEditor) {
        refs.push({ kind: 'selection', mention: m.raw });
      }
      continue;
    }
    if (m.target === 'problems') {
      refs.push({ kind: 'problems', mention: m.raw });
      continue;
    }
    if (m.target === 'codebase') {
      // search with what the user wrote, without the @references
      const mentions = findMentions(text);
      let query = '';
      let at = 0;
      for (const x of mentions) {
        query += text.slice(at, x.start);
        at = x.end;
      }
      query += text.slice(at);
      refs.push({ kind: 'codebase', query: query.replace(/\s+/g, ' ').trim(), mention: m.raw });
      continue;
    }
    if (!root && !path.isAbsolute(m.target)) {
      continue;
    }
    const abs = path.resolve(root ?? '', m.target);
    const stat = await fs.stat(abs).catch(() => undefined);
    if (stat?.isFile()) {
      refs.push({ kind: 'file', path: abs, mention: m.raw });
    } else if (stat?.isDirectory()) {
      refs.push({ kind: 'folder', path: abs, mention: m.raw });
    }
  }
  return refs;
}

/** Attachments with inline references first; a chip for the same file as an inline reference is dropped. */
export function mergeRefs(chips: AttachmentRef[], inline: AttachmentRef[], root: string | undefined): AttachmentRef[] {
  const key = (r: AttachmentRef) => ('path' in r && r.path ? `${r.kind}:${path.resolve(root ?? '', r.path).toLowerCase()}` : undefined);
  const inlineKeys = new Set(inline.map(key).filter(Boolean));
  return [
    ...inline,
    ...chips.filter(c => !inlineKeys.has(key(c)) && !(c.kind === 'selection' && inline.some(i => i.kind === 'selection'))),
  ];
}

const MAX_PICKED_IMAGE = 8 * 1024 * 1024;

/** "Upload from computer…": the native file dialog; images come back with their data (for the preview). */
export async function pickFiles(): Promise<{ files: PickedFile[]; errors: string[] }> {
  const uris = await vscode.window.showOpenDialog({
    canSelectMany: true,
    canSelectFiles: true,
    canSelectFolders: false,
    openLabel: 'Attach',
  });
  const files: PickedFile[] = [];
  const errors: string[] = [];
  for (const uri of uris ?? []) {
    const abs = uri.fsPath;
    const label = path.basename(abs);
    try {
      const type = await fileTypeOf(abs);
      if (type.kind === 'image') {
        const size = (await fs.stat(abs)).size;
        if (size > MAX_PICKED_IMAGE) {
          errors.push(`${label} is too large to attach as an image.`);
          continue;
        }
        const data = (await fs.readFile(abs)).toString('base64');
        files.push({ ref: { kind: 'image', mimeType: type.mimeType!, data, name: label }, label, title: abs });
      } else {
        files.push({ ref: { kind: 'file', path: abs }, label, title: abs });
      }
    } catch (err) {
      errors.push(`Could not attach ${label}: ${(err as Error).message}`);
    }
  }
  return { files, errors };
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
  if (host.codebase?.state().available) {
    specials.push({ kind: 'codebase', label: 'Codebase', detail: 'search the workspace index for what your message is about' });
  }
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
