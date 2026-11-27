import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import { Marked, Tokens } from 'marked';

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const marked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    code({ text, lang }: Tokens.Code): string {
      const language = (lang || '').trim().split(/\s+/)[0];
      let highlighted: string;
      try {
        highlighted =
          language && hljs.getLanguage(language)
            ? hljs.highlight(text, { language, ignoreIllegals: true }).value
            : escapeHtml(text);
      } catch {
        highlighted = escapeHtml(text);
      }
      const label = escapeHtml(language || 'text');
      return (
        `<div class="code-block" data-lang="${label}">` +
        `<div class="code-toolbar"><span class="code-lang">${label}</span><span class="code-actions">` +
        `<button class="icon-btn" data-action="copy" title="Copy"><span class="codicon codicon-copy"></span></button>` +
        `<button class="icon-btn" data-action="insert" title="Insert at cursor"><span class="codicon codicon-insert"></span></button>` +
        `<button class="icon-btn" data-action="newfile" title="Open in new file"><span class="codicon codicon-new-file"></span></button>` +
        `</span></div><pre><code class="hljs">${highlighted}</code></pre></div>`
      );
    },
  },
});

const cache = new Map<string, string>();

/** Render untrusted markdown (model output) to sanitized HTML. */
export function renderMarkdown(src: string): string {
  const hit = cache.get(src);
  if (hit !== undefined) {
    return hit;
  }
  const html = DOMPurify.sanitize(marked.parse(src, { async: false }) as string, {
    ADD_ATTR: ['data-action', 'data-lang'],
    FORBID_TAGS: ['style', 'form', 'input', 'iframe'],
  });
  if (cache.size > 300) {
    cache.clear();
  }
  cache.set(src, html);
  return html;
}
