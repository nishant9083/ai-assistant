import { decodeEntities, htmlToText } from '../../util/htmlToText';
import { Tool, ToolContext, ToolError, ToolResult, truncate } from '../types';
import { formatBytes, IMAGE_FORMATS, MAX_IMAGE_BYTES, sniffImage } from '../../util/images';
import { CODEPILOT_VERSION } from '../../version';

export interface WebSearchConfig {
  provider: 'duckduckgo' | 'searxng' | 'brave';
  /** SearXNG instance base URL (JSON format must be enabled) */
  searxngUrl?: string;
  braveApiKey?: string;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

const USER_AGENT = `Mozilla/5.0 (compatible; CodePilot/${CODEPILOT_VERSION}; +https://marketplace.visualstudio.com)`;
const FETCH_TIMEOUT_MS = 20_000;
const MAX_BYTES = 3 * 1024 * 1024;

// ------------------------------------------------------------------ search backends

/** Parse DuckDuckGo's HTML results page. */
export function parseDuckDuckGo(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/).slice(1);
  for (const b of blocks) {
    const a = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b);
    if (!a) {
      continue;
    }
    let url = decodeEntities(a[1]);
    const redirect = /[?&]uddg=([^&]+)/.exec(url);
    if (redirect) {
      url = decodeURIComponent(redirect[1]);
    } else if (url.startsWith('//')) {
      url = 'https:' + url;
    }
    if (/duckduckgo\.com\/y\.js|ad_domain|ad_provider/.test(url) || /result--ad/.test(b.slice(0, 200))) {
      continue; // ads
    }
    const snippet = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(a|div|td)>/.exec(b)?.[1] ?? '';
    const clean = (s: string) =>
      decodeEntities(s.replace(/<[^>]+>/g, ''))
        .replace(/\s+/g, ' ')
        .trim();
    results.push({ title: clean(a[2]), url, snippet: clean(snippet) });
  }
  return results;
}

async function getText(url: string, signal: AbortSignal, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  const res = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
    headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.8', ...headers },
  });
  return { status: res.status, text: await res.text() };
}

export async function webSearch(query: string, max: number, cfg: WebSearchConfig, signal: AbortSignal): Promise<SearchResult[]> {
  if (cfg.provider === 'searxng') {
    if (!cfg.searxngUrl) {
      throw new ToolError('SearXNG is selected but ai-assistant.web.searxngUrl is not set.');
    }
    const url = `${cfg.searxngUrl.replace(/\/+$/, '')}/search?format=json&q=${encodeURIComponent(query)}`;
    const { status, text } = await getText(url, signal, { Accept: 'application/json' });
    if (status !== 200) {
      throw new ToolError(`SearXNG returned HTTP ${status}. Make sure the JSON output format is enabled on the instance.`);
    }
    const data = JSON.parse(text) as { results?: { title?: string; url?: string; content?: string }[] };
    return (data.results ?? []).slice(0, max).map(r => ({ title: r.title ?? '', url: r.url ?? '', snippet: r.content ?? '' }));
  }
  if (cfg.provider === 'brave') {
    if (!cfg.braveApiKey) {
      throw new ToolError('Brave Search is selected but no API key is set (CodePilot: Set Brave Search API Key).');
    }
    const url = `https://api.search.brave.com/res/v1/web/search?count=${max}&q=${encodeURIComponent(query)}`;
    const { status, text } = await getText(url, signal, { Accept: 'application/json', 'X-Subscription-Token': cfg.braveApiKey });
    if (status !== 200) {
      throw new ToolError(`Brave Search returned HTTP ${status}: ${text.slice(0, 200)}`);
    }
    const data = JSON.parse(text) as { web?: { results?: { title?: string; url?: string; description?: string }[] } };
    return (data.web?.results ?? []).slice(0, max).map(r => ({
      title: r.title ?? '',
      url: r.url ?? '',
      snippet: decodeEntities((r.description ?? '').replace(/<[^>]+>/g, '')),
    }));
  }
  // DuckDuckGo (no key)
  const { status, text } = await getText(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, signal);
  if (status !== 200 || (/anomaly|challenge/i.test(text.slice(0, 5000)) && !/result__a/.test(text))) {
    throw new ToolError(
      `DuckDuckGo did not return results (HTTP ${status}; it may be rate limiting). Try again later, or configure SearXNG or Brave Search in settings (ai-assistant.web.searchProvider).`
    );
  }
  return parseDuckDuckGo(text).slice(0, max);
}

// ------------------------------------------------------------------ fetch

/** Block obviously local / private targets (basic SSRF protection). */
export function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ToolError(`Invalid URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ToolError('Only http and https URLs can be fetched.');
  }
  const h = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const privateHost =
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^0\./.test(h) ||
    h === '::1' ||
    /^f[cd][0-9a-f]{2}:/.test(h) ||
    /^fe80:/.test(h);
  if (privateHost) {
    throw new ToolError('Fetching local or private network addresses is not allowed.');
  }
  return url;
}

/**
 * Position of a section in the converted Markdown. Markdown adds escapes (\_ \*), code ticks and
 * bold markers, so the match tolerates those between characters; headings are preferred.
 */
export function findAnchor(text: string, anchorText: string): number {
  const key = anchorText.split('(')[0].trim().slice(0, 40) || anchorText.slice(0, 40);
  const fuzzy = [...key].map(ch => '[\\\\`*]*' + ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
  const heading = new RegExp(`^#+ +${fuzzy}`, 'm').exec(text);
  if (heading) {
    return heading.index;
  }
  const line = new RegExp(`^[ \\t>*\`-]*${fuzzy}`, 'm').exec(text);
  return line ? line.index : text.indexOf(key);
}

interface FetchArgs {
  url: string;
  start_index?: number;
}

/** An image URL: hand the picture to the model if it can see images. */
async function fetchImage(res: Response, url: string, type: string, ctx: ToolContext): Promise<ToolResult> {
  if (!ctx.vision) {
    throw new ToolError(`${url} is an image (${type}), but the current model cannot see images.`);
  }
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_IMAGE_BYTES) {
    throw new ToolError(`${url} is an image of ${formatBytes(declared)}; images up to ${formatBytes(MAX_IMAGE_BYTES)} can be viewed.`);
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > MAX_IMAGE_BYTES) {
    throw new ToolError(
      `${url} is an image of ${formatBytes(buf.byteLength)}; images up to ${formatBytes(MAX_IMAGE_BYTES)} can be viewed.`
    );
  }
  // trust the bytes over the header
  const mimeType = sniffImage(buf);
  if (!mimeType) {
    throw new ToolError(`${url} is an image in a format models can't read (${type}); they take ${IMAGE_FORMATS}.`);
  }
  return {
    content: `Source: ${res.url || url}\n${mimeType.replace('image/', '').toUpperCase()} image, ${formatBytes(buf.byteLength)}. The image is attached below.`,
    images: [{ type: 'image', mimeType, data: Buffer.from(buf).toString('base64') }],
  };
}

export const webFetchTool: Tool<FetchArgs> = {
  name: 'web_fetch',
  description:
    'Fetch a public web page (documentation, article, issue, API reference) and return its readable text as Markdown. Long pages are cut; call again with start_index to read further. An image URL (PNG, JPEG, WebP, GIF) is returned as an image if the current model can see images.',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Full http(s) URL' },
      start_index: { type: 'integer', description: 'Character offset to continue reading a long page (default 0)' },
    },
    required: ['url'],
  },
  risk: 'network',
  modes: ['ask', 'plan', 'agent'],
  ruleKind: 'command',
  ruleTarget: a => a.url,
  suggestRules: a => {
    let host = a.url;
    try {
      const u = new URL(a.url);
      host = `${u.protocol}//${u.host}`;
    } catch {
      // keep raw
    }
    return { rules: [`web_fetch(${host}/*)`], label: `pages on ${host.replace(/^https?:\/\//, '')}` };
  },
  summarize: a => `Fetch ${a.url}${a.start_index ? ` (from ${a.start_index})` : ''}`,
  async preview(a) {
    checkUrl(a.url);
    return { kind: 'args', args: { url: a.url } };
  },
  async execute(a, ctx) {
    const url = checkUrl(a.url);
    let res: Response;
    try {
      res = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5' },
      });
    } catch (err) {
      throw new ToolError(`Could not fetch ${url}: ${(err as Error).message}`);
    }
    // a redirect must not end up on a private address either
    checkUrl(res.url || url.toString());
    if (!res.ok) {
      throw new ToolError(`${url} returned HTTP ${res.status} ${res.statusText}`);
    }
    const type = res.headers.get('content-type') ?? '';
    if (/^image\//i.test(type) && !/svg/i.test(type)) {
      return fetchImage(res, url.toString(), type, ctx);
    }
    if (!/text|json|xml|javascript/i.test(type)) {
      throw new ToolError(`${url} is not a text page (content-type: ${type || 'unknown'}).`);
    }
    const buf = await res.arrayBuffer();
    const raw = new TextDecoder().decode(buf.byteLength > MAX_BYTES ? buf.slice(0, MAX_BYTES) : buf);
    let title: string | undefined;
    let text: string;
    let anchorText: string | undefined;
    if (/html|xml/i.test(type) && /<(html|body|div|p)[\s>]/i.test(raw)) {
      // keep the #fragment: the final URL reported by fetch() drops it
      const finalUrl = new URL(res.url || url.toString());
      finalUrl.hash = url.hash;
      const doc = htmlToText(raw, finalUrl.toString());
      title = doc.title;
      text = doc.text;
      anchorText = doc.anchorText;
    } else if (/json/i.test(type)) {
      try {
        text = JSON.stringify(JSON.parse(raw), null, 2);
      } catch {
        text = raw;
      }
    } else {
      text = raw;
    }
    let start = Math.max(0, a.start_index ?? 0);
    let fromAnchor = false;
    if (a.start_index === undefined && anchorText) {
      // the URL points at a section (#id): start reading at the paragraph containing it
      const idx = findAnchor(text, anchorText);
      if (idx > 0) {
        const para = text.lastIndexOf('\n\n', idx);
        start = para > 0 ? para + 2 : idx;
        fromAnchor = true;
      }
    }
    const budget = Math.max(2000, ctx.maxResultChars - 400);
    const slice = text.slice(start, start + budget);
    const more = start + budget < text.length;
    const position = fromAnchor
      ? `(starting at the section "${anchorText}", character ${start} of ${text.length})\n`
      : start
        ? `(from character ${start} of ${text.length})\n`
        : '';
    const header = `${title ? `# ${title}\n` : ''}Source: ${res.url || url}\n${position}`;
    const footer = more
      ? `\n\n… [${text.length - start - budget} more characters — call web_fetch with start_index=${start + budget} to continue]`
      : '';
    return { content: truncate(`${header}\n${slice}${footer}`, ctx.maxResultChars) };
  },
};

interface SearchArgs {
  query: string;
  max_results?: number;
}

export function createWebSearchTool(config: () => WebSearchConfig): Tool<SearchArgs> {
  return {
    name: 'web_search',
    description:
      'Search the web. Returns titles, URLs and snippets. Use it for up-to-date information: library docs, error messages, release notes, APIs. Then use web_fetch to read the most relevant result.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query (keywords work best)' },
        max_results: { type: 'integer', description: 'Number of results (default 6, max 10)' },
      },
      required: ['query'],
    },
    risk: 'network',
    modes: ['ask', 'plan', 'agent'],
    autoApprove: true,
    ruleKind: 'command',
    ruleTarget: a => a.query,
    suggestRules: () => ({ rules: ['web_search'], label: 'web searches' }),
    summarize: a => `Search the web for "${a.query}"`,
    async execute(a, ctx) {
      if (!a.query?.trim()) {
        throw new ToolError('query is empty.');
      }
      const max = Math.min(10, Math.max(1, a.max_results ?? 6));
      const results = await webSearch(a.query.trim(), max, config(), ctx.signal);
      if (!results.length) {
        return { content: `No results for "${a.query}". Try different keywords.` };
      }
      const body = results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ''}`).join('\n\n');
      return { content: truncate(`Results for "${a.query}":\n\n${body}`, ctx.maxResultChars) };
    },
  };
}
