import { Message, renderAttachment, textOf } from '../protocol/messages';
import type { Session } from '../sessions/sessionStore';
import { completeText, LlmDeps, utilityModel } from './llm';

/** Short title for a chat from its first exchange. */
export async function generateTitle(
  deps: LlmDeps,
  firstUser: string,
  firstAnswer: string,
  signal: AbortSignal
): Promise<string | undefined> {
  const raw = await completeText(deps, {
    model: utilityModel(deps.config()),
    system:
      'Write a short title (3-6 words) for this coding conversation. Reply with the title only: no quotes, no punctuation at the end, no prefix.',
    user: `User: ${firstUser.slice(0, 1500)}\n\nAssistant: ${firstAnswer.slice(0, 800)}`,
    signal,
    options: { maxTokens: 24, temperature: 0.3 },
  });
  const title = raw
    .split('\n')[0]
    .replace(/^(title:\s*)/i, '')
    .replace(/^["'`*#\s]+|["'`*.\s]+$/g, '')
    .trim();
  return title && title.length <= 80 ? title : undefined;
}

/** Export a session as Markdown. */
export function sessionToMarkdown(session: Session): string {
  const out: string[] = [
    `# ${session.title}`,
    '',
    `_Exported from CodePilot · ${new Date(session.updatedAt).toLocaleString()}${session.model ? ` · ${session.model}` : ''}_`,
    '',
  ];
  if (session.summary) {
    out.push('> **Summary of earlier conversation**', '>', ...session.summary.text.split('\n').map(l => `> ${l}`), '');
  }
  const fence = (s: string) => (s.includes('```') ? '````' : '```');
  for (const m of session.messages) {
    if (m.role === 'user') {
      out.push('## 🧑 User', '');
      for (const p of m.parts) {
        if (p.type === 'attachment') {
          out.push(`<details><summary>📎 ${p.label}</summary>`, '', fence(p.content), p.content, fence(p.content), '', '</details>', '');
        }
      }
      out.push(textOf(m), '');
    } else if (m.role === 'assistant') {
      const text = textOf(m)
        .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '')
        .trim();
      const calls = m.parts.filter(p => p.type === 'tool_call');
      if (text || calls.length) {
        out.push('## 🤖 CodePilot', '');
      }
      if (text) {
        out.push(text, '');
      }
      for (const c of calls) {
        if (c.type === 'tool_call') {
          out.push(`- 🔧 \`${c.name}\` ${'`'}${JSON.stringify(c.args).slice(0, 200)}${'`'}`);
        }
      }
      if (calls.length) {
        out.push('');
      }
      if (m.status === 'error' && m.error) {
        out.push(`> ⚠️ ${m.error}`, '');
      }
    } else if (m.role === 'tool') {
      for (const p of m.parts) {
        if (p.type === 'tool_result') {
          const body = p.content.length > 2000 ? p.content.slice(0, 2000) + '\n…' : p.content;
          out.push(
            `<details><summary>${p.isError ? '❌' : '✅'} ${p.summary ?? p.name}</summary>`,
            '',
            fence(body),
            body,
            fence(body),
            '',
            '</details>',
            ''
          );
        }
      }
    }
  }
  return out.join('\n');
}

/** Text of a user message including attachments, for display in the composer when editing. */
export function editableText(m: Message): string {
  return textOf(m);
}

export { renderAttachment };
