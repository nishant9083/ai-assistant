import * as path from 'path';
import * as vscode from 'vscode';
import type { AgentEvent } from '../../core/agent/events';
import { expandPromptCommand } from '../../core/context/promptCommands';
import { Message, newId, Part } from '../../core/protocol/messages';
import type { ChatMode } from '../../core/protocol/models';
import type { ApprovalAction } from '../../core/protocol/permissions';
import type { QuestionAnswer, QuestionRequest, QuestionResponse } from '../../core/protocol/questions';
import type { AttachmentRef } from '../../core/protocol/webview';
import { scratchDirFor } from '../../core/sessions/scratch';
import { resolveAttachments } from './attachments';
import type { ChatController } from './chatController';

export const PARTICIPANT_ID = 'codepilot.chat';
/** Native chat has no conversation id; allowances and checkpoints share this session. */
const NATIVE_SESSION = 'native-chat';

function historyToMessages(context: vscode.ChatContext): Message[] {
  const out: Message[] = [];
  for (const turn of context.history) {
    if (turn instanceof vscode.ChatRequestTurn) {
      if (turn.participant !== PARTICIPANT_ID) {
        continue;
      }
      const text = (turn.command ? `/${turn.command} ` : '') + turn.prompt;
      out.push({ id: newId('m'), role: 'user', createdAt: Date.now(), parts: [{ type: 'text', text }] });
    } else if (turn instanceof vscode.ChatResponseTurn) {
      if (turn.participant !== PARTICIPANT_ID) {
        continue;
      }
      const text = turn.response
        .map(p => (p instanceof vscode.ChatResponseMarkdownPart ? p.value.value : ''))
        .join('')
        .trim();
      if (text) {
        out.push({ id: newId('m'), role: 'assistant', createdAt: Date.now(), parts: [{ type: 'text', text }] });
      }
    }
  }
  return out;
}

async function referencesToParts(request: vscode.ChatRequest, controller: ChatController, budget: number): Promise<Part[]> {
  const refs: AttachmentRef[] = [];
  const extra: Part[] = [];
  for (const r of request.references) {
    const v = r.value;
    if (v instanceof vscode.Uri && v.scheme === 'file') {
      refs.push({ kind: 'file', path: v.fsPath });
    } else if (v instanceof vscode.Location) {
      const doc = await vscode.workspace.openTextDocument(v.uri);
      const rel = vscode.workspace.asRelativePath(v.uri);
      const lines = `${v.range.start.line + 1}-${v.range.end.line + 1}`;
      extra.push({
        type: 'attachment',
        kind: 'selection',
        label: `${path.basename(rel)}:${lines}`,
        path: `${rel}:${lines}`,
        content: '```' + doc.languageId + '\n' + doc.getText(v.range) + '\n```',
      });
    }
  }
  const { parts } = await resolveAttachments(refs, controller.vscodeHost, budget, {
    vision: !!controller.capabilities.peek(controller.currentModel)?.vision,
    scratchDir: scratchDirFor(controller.vscodeHost.storageDir(), NATIVE_SESSION),
  });
  return [...parts, ...extra];
}

/**
 * The chat view has no form controls, so each question is a Quick Pick:
 * the options plus "Other…" (free text). Escape on any question skips them all.
 */
async function askWithQuickPick(req: QuestionRequest, token: vscode.CancellationToken): Promise<QuestionResponse> {
  const answers: QuestionAnswer[] = [];
  const total = req.questions.length;
  for (const [i, q] of req.questions.entries()) {
    type Item = vscode.QuickPickItem & { other?: boolean };
    const items: Item[] = [
      ...q.options.map(o => ({ label: o.label, detail: o.description })),
      { label: '$(edit) Other…', detail: 'Type your own answer', other: true },
    ];
    const picked = await vscode.window.showQuickPick(
      items,
      {
        title: `CodePilot asks${total > 1 ? ` (${i + 1}/${total})` : ''}${q.header ? ` — ${q.header}` : ''}`,
        placeHolder: q.question,
        ignoreFocusOut: true,
      },
      token
    );
    if (!picked) {
      return { dismissed: true };
    }
    if (picked.other) {
      const text = await vscode.window.showInputBox({ title: q.header ?? 'Your answer', prompt: q.question, ignoreFocusOut: true }, token);
      if (!text?.trim()) {
        return { dismissed: true };
      }
      answers.push({ question: q.question, answer: text.trim(), custom: true });
    } else {
      answers.push({ question: q.question, answer: picked.label });
    }
  }
  return { answers };
}

function fence(text: string, lang = ''): string {
  const f = text.includes('```') ? '````' : '```';
  return `\n${f}${lang}\n${text}\n${f}\n`;
}

/** Register `@codepilot` in VS Code's built-in Chat view, backed by the same agent. */
export function registerChatParticipant(context: vscode.ExtensionContext, controller: ChatController): vscode.Disposable | undefined {
  if (!vscode.chat?.createChatParticipant) {
    return undefined;
  }

  const handler: vscode.ChatRequestHandler = async (request, chatContext, stream, token) => {
    const model = controller.currentModel;
    if (controller.connectionState.status !== 'connected' || !model) {
      await controller.refreshModels();
    }
    if (controller.connectionState.status !== 'connected' || !controller.currentModel) {
      stream.markdown(
        `CodePilot can't reach **${controller.connectionState.provider}** at \`${controller.connectionState.baseUrl}\`. ` +
          'Start your model server (e.g. `ollama serve`) or change the URL in settings.'
      );
      stream.button({ command: 'ai-assistant.openSettings', title: 'Open CodePilot settings' });
      return {};
    }

    // mode & prompt commands
    let mode: ChatMode = controller.defaultMode;
    let prompt = request.prompt;
    let attachSelection = false;
    let attachProblems = false;
    let agent: string | undefined;
    const cmd = request.command;
    if (cmd === 'ask' || cmd === 'plan' || cmd === 'agent') {
      mode = cmd;
    } else if (cmd) {
      const expanded = expandPromptCommand(`/${cmd} ${prompt}`, controller.promptCommands());
      if (expanded) {
        prompt = expanded.text;
        mode = expanded.command.mode ?? mode;
        agent = expanded.command.agent;
        attachSelection = !!expanded.command.attachSelection;
        attachProblems = !!expanded.command.attachProblems;
      }
    }

    const numCtx = controller.capabilities.effectiveContext(controller.currentModel);
    const budget = Math.floor(numCtx * 3.5 * 0.35);
    const parts: Part[] = await referencesToParts(request, controller, budget);
    if (attachSelection && !parts.length && vscode.window.activeTextEditor) {
      const auto: AttachmentRef[] = [{ kind: 'selection' }];
      if (attachProblems) {
        auto.push({ kind: 'problems', path: vscode.workspace.asRelativePath(vscode.window.activeTextEditor.document.uri) });
      }
      parts.push(...(await resolveAttachments(auto, controller.vscodeHost, budget)).parts);
    }
    parts.push({ type: 'text', text: prompt });
    const userMsg: Message = { id: newId('m'), role: 'user', createdAt: Date.now(), parts };
    const history = [...historyToMessages(chatContext), userMsg];

    const abort = new AbortController();
    const sub = token.onCancellationRequested(() => abort.abort());
    let thinkingShown = false;
    const root = controller.vscodeHost.workspaceRoot();

    const render = (ev: AgentEvent) => {
      switch (ev.type) {
        case 'text_delta':
          stream.markdown(ev.text.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, ''));
          break;
        case 'thinking_delta':
          if (!thinkingShown) {
            stream.progress('Thinking…');
            thinkingShown = true;
          }
          break;
        case 'tool_start':
          stream.progress(ev.summary);
          break;
        case 'tool_end': {
          const r = ev.result;
          if (r.meta?.diff && !r.isError) {
            stream.markdown(`\n\n**${r.summary}** (+${r.meta.added ?? 0} −${r.meta.removed ?? 0})`);
            stream.markdown(fence(r.meta.diff.split('\n').slice(2).join('\n'), 'diff'));
            if (r.meta.path && root) {
              stream.reference(vscode.Uri.file(path.resolve(root, r.meta.path)));
            }
          } else if (r.name === 'run_command') {
            const tail = r.content.split('\n').slice(-15).join('\n');
            stream.markdown(
              `\n\n**${r.summary}** — ${r.meta?.shell ? `${r.meta.shell}, ` : ''}${r.meta?.timedOut ? 'timed out' : `exit ${r.meta?.exitCode ?? '?'}`}`
            );
            stream.markdown(fence(tail));
          } else if (r.name === 'read_file' && !r.isError && root) {
            const p = (r.summary ?? '').replace(/^Read /, '').replace(/ \(lines.*\)$/, '');
            stream.reference(vscode.Uri.file(path.resolve(root, p)));
          } else if (r.isError) {
            stream.markdown(`\n\n> ⚠️ ${r.summary}: ${r.content.split('\n')[0].slice(0, 200)}\n\n`);
          }
          break;
        }
        case 'approval_request': {
          const req = ev.request;
          stream.markdown(`\n\n🛡️ **${req.summary}** — ${req.reason}\n`);
          if (req.preview?.kind === 'diff') {
            stream.markdown(fence(req.preview.diff.split('\n').slice(2).join('\n'), 'diff'));
          } else if (req.preview?.kind === 'command') {
            if (req.preview.shell) {
              stream.markdown(`\n_in ${req.preview.shell}_\n`);
            }
            stream.markdown(fence(req.preview.command, 'sh'));
          }
          const btn = (action: ApprovalAction, title: string) =>
            stream.button({ command: 'ai-assistant.resolveApproval', title, arguments: [req.id, action] });
          btn('allow_once', 'Allow');
          btn('allow_session', `Allow ${req.suggestedLabel} for this chat`);
          btn('deny', 'Deny');
          break;
        }
        case 'approval_resolved':
          stream.markdown(ev.action === 'deny' ? '\n\n_Declined._\n\n' : '\n\n_Approved._\n\n');
          break;
        case 'notice':
          stream.markdown(`\n\n> ${ev.level === 'warning' ? '⚠️' : 'ℹ️'} ${ev.message}\n\n`);
          break;
        case 'files_changed':
          stream.markdown(`\n\nChanged ${ev.checkpoint.files.length} file(s): ${ev.checkpoint.files.map(f => `\`${f}\``).join(', ')}\n`);
          stream.button({
            command: 'ai-assistant.undoCheckpoint',
            title: 'Undo these changes',
            arguments: [NATIVE_SESSION, ev.checkpoint.turnId],
          });
          break;
        case 'message_end':
          if (ev.message.status === 'error' && ev.message.error) {
            stream.markdown(`\n\n**Error:** ${ev.message.error}`);
          }
          break;
      }
    };

    try {
      for await (const ev of controller.agent.runTurn(history, {
        model: controller.currentModel,
        mode,
        signal: abort.signal,
        sessionId: NATIVE_SESSION,
        userMessageId: userMsg.id,
        agent,
      })) {
        if (ev.type === 'question_request') {
          const qs = ev.request.questions;
          stream.markdown(
            `\n\n❓ **CodePilot has ${qs.length > 1 ? `${qs.length} questions` : 'a question'}** (answer in the picker at the top of the window)\n`
          );
          for (const q of qs) {
            stream.markdown(`\n- ${q.header ? `**${q.header}:** ` : ''}${q.question}`);
          }
          const res = await askWithQuickPick(ev.request, token);
          controller.resolveQuestion(ev.request.id, res);
          stream.markdown(
            res.dismissed ? '\n\n_Skipped._\n\n' : '\n\n' + res.answers.map(a => `- ${a.question} → **${a.answer}**`).join('\n') + '\n\n'
          );
          continue;
        }
        render(ev);
      }
    } finally {
      sub.dispose();
    }
    return { metadata: { model: controller.currentModel, mode } };
  };

  const participant = vscode.chat.createChatParticipant(PARTICIPANT_ID, handler);
  // the bot glyph from resources/codepilot.ttf (contributes.icons), coloured by the theme
  participant.iconPath = new vscode.ThemeIcon('codepilot-bot');
  participant.followupProvider = {
    provideFollowups: () => [],
  };

  const cmds = [
    vscode.commands.registerCommand('ai-assistant.resolveApproval', (id: string, action: ApprovalAction) =>
      controller.resolveApproval(id, { action })
    ),
    vscode.commands.registerCommand('ai-assistant.undoCheckpoint', (sessionId: string, turnId: string) =>
      controller.restoreCheckpoint(sessionId, turnId)
    ),
  ];
  return vscode.Disposable.from(participant, ...cmds);
}
