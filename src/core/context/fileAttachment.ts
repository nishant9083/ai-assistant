/**
 * A file the user attached (with + or an inline @reference) turned into message parts:
 * text files as text, images as images, PDFs as metadata + page text (+ page images for vision
 * models), other binary files as a description. Files from outside the workspace are copied into
 * the chat's scratch folder first, so the agent can read more of them later (e.g. more PDF pages).
 */
import * as fs from 'fs/promises';
import * as path from 'path';
import type { AttachmentPart, ImagePart } from '../protocol/messages';
import { describeBinary, fileTypeOf } from '../documents/fileType';
import { DocumentError, formatPages, MAX_PDF_BYTES, readPdf } from '../documents/pdf';
import { isInside, toPosix } from '../tools/fsutil';
import { formatBytes, MAX_IMAGE_BYTES } from '../util/images';

/** Uploads bigger than this are described, not copied. */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

export interface AttachFileOptions {
  workspaceRoot?: string;
  /** the chat's scratch folder; files from outside the workspace are copied to <scratch>/attachments */
  scratchDir?: string;
  /** the model can see images */
  vision: boolean;
  /** character budget for this file's text */
  budgetChars: number;
  /** the inline @reference that attached it */
  mention?: string;
  /** read a text file, preferring unsaved editor content (defaults to the file on disk) */
  readText?(abs: string): Promise<string | undefined>;
}

export interface AttachedFile {
  parts: (AttachmentPart | ImagePart)[];
  /** shown to the user when the file can't be attached */
  error?: string;
}

function clip(text: string, max: number): { content: string; truncated: boolean } {
  if (text.length <= max) {
    return { content: text, truncated: false };
  }
  return { content: `${text.slice(0, max)}\n… [truncated, ${text.length - max} more characters]`, truncated: true };
}

/** Copy into <scratch>/attachments, keeping the name (made unique); returns the copy's path. */
async function copyToScratch(abs: string, scratchDir: string): Promise<string> {
  const dir = path.join(scratchDir, 'attachments');
  await fs.mkdir(dir, { recursive: true });
  const ext = path.extname(abs);
  const base = path.basename(abs, ext);
  for (let i = 0; ; i++) {
    const target = path.join(dir, i ? `${base}-${i + 1}${ext}` : `${base}${ext}`);
    const existing = await fs.stat(target).catch(() => undefined);
    if (!existing) {
      await fs.copyFile(abs, target);
      return target;
    }
    // the same file attached again: reuse the copy
    const src = await fs.stat(abs);
    if (existing.size === src.size && existing.mtimeMs >= src.mtimeMs) {
      return target;
    }
  }
}

/** How the agent refers to a file: workspace-relative, or $CODEPILOT_SCRATCH/… */
function shownPath(abs: string, opts: AttachFileOptions): string {
  if (opts.scratchDir && isInside(opts.scratchDir, abs)) {
    return `$CODEPILOT_SCRATCH/${toPosix(path.relative(opts.scratchDir, abs))}`;
  }
  if (opts.workspaceRoot && isInside(opts.workspaceRoot, abs)) {
    return toPosix(path.relative(opts.workspaceRoot, abs)) || '.';
  }
  return toPosix(abs);
}

export async function attachFile(file: string, opts: AttachFileOptions): Promise<AttachedFile> {
  let abs = path.resolve(opts.workspaceRoot ?? '', file);
  const name = path.basename(abs);
  const stat = await fs.stat(abs).catch(() => undefined);
  if (!stat?.isFile()) {
    return { parts: [], error: `File not found: ${file}` };
  }

  const outside = !(opts.workspaceRoot && isInside(opts.workspaceRoot, abs)) && !(opts.scratchDir && isInside(opts.scratchDir, abs));
  let copied = false;
  if (outside && opts.scratchDir && stat.size <= MAX_UPLOAD_BYTES) {
    abs = await copyToScratch(abs, opts.scratchDir);
    copied = true;
  }
  const shown = shownPath(abs, opts);
  const base = { type: 'attachment' as const, kind: 'file' as const, label: name, path: shown, mention: opts.mention };
  const type = await fileTypeOf(abs);

  switch (type.kind) {
    case 'image': {
      if (!opts.vision) {
        return { parts: [], error: `${name} is an image, but the current model can't see images. Pick a model with the vision badge.` };
      }
      if (stat.size > MAX_IMAGE_BYTES) {
        return { parts: [], error: `${name} is ${formatBytes(stat.size)}; images up to ${formatBytes(MAX_IMAGE_BYTES)} can be attached.` };
      }
      const data = (await fs.readFile(abs)).toString('base64');
      return { parts: [{ type: 'image', mimeType: type.mimeType!, data, label: name, mention: opts.mention }] };
    }
    case 'pdf': {
      if (stat.size > MAX_PDF_BYTES) {
        return {
          parts: [{ ...base, content: describeBinary(shown, stat.size, type), detail: 'PDF, too large to read' }],
        };
      }
      try {
        const r = await readPdf(await fs.readFile(abs), {
          maxChars: opts.budgetChars,
          vision: opts.vision,
          shownPath: shown,
          size: stat.size,
        });
        const pages =
          r.pages.length === r.totalPages
            ? `${r.totalPages} page${r.totalPages === 1 ? '' : 's'}`
            : `pages ${formatPages(r.pages)} of ${r.totalPages}`;
        const att: AttachmentPart = {
          ...base,
          content: r.text,
          truncated: r.pages.length < r.totalPages || r.truncated,
          detail: `PDF, ${pages}${r.images.length ? `, ${r.images.length} image${r.images.length === 1 ? '' : 's'}` : ''}`,
        };
        return { parts: [att, ...r.images] };
      } catch (err) {
        if (err instanceof DocumentError) {
          return { parts: [{ ...base, content: err.message, detail: 'PDF, unreadable' }] };
        }
        throw err;
      }
    }
    case 'binary':
      return {
        parts: [
          {
            ...base,
            content:
              describeBinary(shown, stat.size, type) +
              (copied ? ` A copy is in your scratch folder at ${shown}.` : outside ? ` It is at ${shown}, outside the workspace.` : ''),
            detail: `${type.description}, ${formatBytes(stat.size)}`,
          },
        ],
      };
    case 'text': {
      const text = (await opts.readText?.(abs)) ?? (await fs.readFile(abs, 'utf8'));
      const { content, truncated } = clip(text, opts.budgetChars);
      const more = truncated && copied ? `\n[The full file is at ${shown}; read the rest with read_file.]` : '';
      return { parts: [{ ...base, content: content + more, truncated }] };
    }
  }
}
