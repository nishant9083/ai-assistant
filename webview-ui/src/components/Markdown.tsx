import { memo, MouseEvent, useMemo } from 'react';
import { renderMarkdown } from '../markdown';
import { post } from '../vscode';

function onClick(e: MouseEvent<HTMLDivElement>) {
  // an inline @reference in a sent message
  const pill = (e.target as HTMLElement).closest<HTMLElement>('.mention-pill[data-path]');
  if (pill?.dataset.path) {
    post({ type: 'open_file', path: pill.dataset.path });
    return;
  }
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
  if (!btn) {
    return;
  }
  const block = btn.closest('.code-block');
  const code = block?.querySelector('code')?.textContent ?? '';
  const lang = block?.getAttribute('data-lang') ?? undefined;
  switch (btn.dataset.action) {
    case 'copy':
      void navigator.clipboard.writeText(code).then(() => {
        btn.classList.add('done');
        setTimeout(() => btn.classList.remove('done'), 1200);
      });
      break;
    case 'insert':
      post({ type: 'insert_code', code });
      break;
    case 'newfile':
      post({ type: 'new_file', code, language: lang === 'text' ? undefined : lang });
      break;
  }
}

export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div className={`markdown ${className ?? ''}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
});
