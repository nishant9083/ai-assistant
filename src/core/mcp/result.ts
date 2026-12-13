import type { ImagePart } from '../protocol/messages';
import type { ToolResult } from '../tools/types';
import { formatBytes, MAX_IMAGE_BYTES, MAX_IMAGES_PER_RESULT } from '../util/images';

/** Result of an MCP tools/call, as far as CodePilot uses it. */
export interface McpCallResult {
  content?: {
    type: string;
    text?: string;
    mimeType?: string;
    /** base64 for image / audio content */
    data?: string;
    uri?: string;
    resource?: { uri: string; text?: string; blob?: string; mimeType?: string };
  }[];
  structuredContent?: unknown;
  isError?: boolean;
}

const VIEWABLE = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

const base64Bytes = (b64: string) => Math.floor((b64.length * 3) / 4);

/** Convert an MCP tool result to a CodePilot tool result: text, plus images the model can look at. */
export function mcpToolResult(res: McpCallResult): ToolResult {
  const parts: string[] = [];
  const images: ImagePart[] = [];

  const addImage = (mimeType: string | undefined, data: string | undefined, label: string) => {
    const type = (mimeType ?? '').toLowerCase();
    const size = data ? base64Bytes(data) : 0;
    if (!data || !VIEWABLE.has(type)) {
      parts.push(`[${label} ${type || 'unknown type'}, ${formatBytes(size)} — format not viewable]`);
    } else if (size > MAX_IMAGE_BYTES) {
      parts.push(`[${label} ${type}, ${formatBytes(size)} — too large to view (limit ${formatBytes(MAX_IMAGE_BYTES)})]`);
    } else if (images.length >= MAX_IMAGES_PER_RESULT) {
      parts.push(`[${label} ${type} not attached: at most ${MAX_IMAGES_PER_RESULT} images per result]`);
    } else {
      images.push({ type: 'image', mimeType: type, data: data.replace(/^data:[^,]*,/, '') });
      parts.push(`[${label} ${images.length}: ${type}, ${formatBytes(size)}, attached]`);
    }
  };

  for (const c of res.content ?? []) {
    if (c.type === 'text') {
      parts.push(c.text ?? '');
    } else if (c.type === 'image') {
      addImage(c.mimeType, c.data, 'image');
    } else if (c.type === 'audio') {
      parts.push(`[audio ${c.mimeType ?? ''}, ${formatBytes(c.data ? base64Bytes(c.data) : 0)}]`);
    } else if (c.type === 'resource') {
      const r = c.resource;
      if (r?.blob && r.mimeType?.startsWith('image/')) {
        addImage(r.mimeType, r.blob, `image (${r.uri})`);
      } else {
        parts.push(r?.text ?? `[resource ${r?.uri}]`);
      }
    } else if (c.type === 'resource_link') {
      parts.push(`[resource ${c.uri}]`);
    }
  }
  if (!parts.length && res.structuredContent !== undefined) {
    parts.push(JSON.stringify(res.structuredContent, null, 2));
  }
  return {
    content: parts.join('\n') || '(no output)',
    isError: res.isError === true,
    images: images.length ? images : undefined,
  };
}
