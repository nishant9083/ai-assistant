/**
 * Images that tools hand to the model (read_file on a picture, MCP screenshots, image URLs).
 */
import type { ImagePart, Message, ToolResultPart } from '../protocol/messages';

/** Largest image a tool may return. Bigger files are refused with advice to shrink them. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Images one tool result may carry. */
export const MAX_IMAGES_PER_RESULT = 4;
/** Tool images sent with one request; older ones are replaced by a note. */
export const MAX_TOOL_IMAGES_PER_REQUEST = 4;

/** Formats vision models and servers commonly accept. */
export const IMAGE_FORMATS = 'PNG, JPEG, WebP or GIF';

/** Detect an image from its first bytes. Returns the MIME type, or undefined if it isn't a supported image. */
export function sniffImage(buf: Uint8Array): string | undefined {
  const b = (i: number) => buf[i];
  if (buf.length >= 8 && b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 6 && String.fromCharCode(b(0), b(1), b(2), b(3)) === 'GIF8') {
    return 'image/gif';
  }
  if (
    buf.length >= 12 &&
    String.fromCharCode(b(0), b(1), b(2), b(3)) === 'RIFF' &&
    String.fromCharCode(b(8), b(9), b(10), b(11)) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return undefined;
}

/** Recognisable image formats that models usually can't take, by extension (for a helpful error). */
export const UNSUPPORTED_IMAGE_EXT = /\.(bmp|tiff?|ico|heic|heif|avif|psd)$/i;

export function formatBytes(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
}

/** Text that introduces a tool's image to the model (images travel in a user message after the tool result). */
export function toolImageCaption(r: Pick<ToolResultPart, 'name' | 'summary' | 'images'>): string {
  const n = r.images?.length ?? 0;
  return `[${n === 1 ? 'Image' : `${n} images`} returned by the ${r.name} tool (${r.summary ?? r.name}). Produced by the tool, not written by the user.]`;
}

/**
 * Decide which tool images are actually sent: none when the model can't see images, otherwise only the most
 * recent ones. Removed images are replaced by a note in the result text so the model knows what happened.
 */
export function prepareToolImages(messages: Message[], o: { vision: boolean; max?: number }): Message[] {
  const max = o.max ?? MAX_TOOL_IMAGES_PER_REQUEST;
  let budget = o.vision ? max : 0;
  const out = [...messages];
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (m.role !== 'tool' || !m.parts.some(p => p.type === 'tool_result' && p.images?.length)) {
      continue;
    }
    // walk results backwards too, so the newest images win
    const parts = [...m.parts];
    for (let j = parts.length - 1; j >= 0; j--) {
      const p = parts[j];
      if (p.type !== 'tool_result' || !p.images?.length) {
        continue;
      }
      const keep = Math.min(p.images.length, budget);
      budget -= keep;
      if (keep === p.images.length) {
        continue;
      }
      const dropped = p.images.length - keep;
      const note = o.vision
        ? `[${dropped} older image${dropped === 1 ? '' : 's'} from this result no longer attached; call the tool again to see ${dropped === 1 ? 'it' : 'them'}.]`
        : `[${dropped} image${dropped === 1 ? '' : 's'} not shown: the current model cannot see images.]`;
      const images: ImagePart[] = p.images.slice(p.images.length - keep);
      parts[j] = { ...p, images: images.length ? images : undefined, content: `${p.content}\n${note}` };
    }
    out[i] = { ...m, parts };
  }
  return out;
}
