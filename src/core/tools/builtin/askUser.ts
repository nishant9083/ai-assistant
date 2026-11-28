import { MAX_OPTIONS, MAX_QUESTIONS, QuestionOption, UserQuestion } from '../../protocol/questions';
import { Tool, ToolError } from '../types';

interface AskArgs {
  questions: unknown;
}

const OTHER = /^(other|others|something else|none of (the|these)( above)?|custom)\b/i;

/** Accepts the shapes small models produce (strings for options, a single question object, an "Other" option) and validates the rest. */
export function normalizeQuestions(raw: unknown): UserQuestion[] {
  let list = raw;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      throw new ToolError('"questions" must be an array of {question, header, options}.');
    }
  }
  if (list && !Array.isArray(list) && typeof list === 'object') {
    list = [list];
  }
  if (!Array.isArray(list) || list.length === 0) {
    throw new ToolError('"questions" must be a non-empty array of {question, header, options}.');
  }
  if (list.length > MAX_QUESTIONS) {
    throw new ToolError(`Ask at most ${MAX_QUESTIONS} questions at once; keep only the most important ones.`);
  }
  return list.map((q, i) => {
    const n = i + 1;
    if (!q || typeof q !== 'object') {
      throw new ToolError(`Question ${n} must be an object with "question" and "options".`);
    }
    const o = q as { question?: unknown; header?: unknown; options?: unknown };
    const question = typeof o.question === 'string' ? o.question.trim() : '';
    if (!question) {
      throw new ToolError(`Question ${n} needs a "question" text.`);
    }
    const options: QuestionOption[] = (Array.isArray(o.options) ? o.options : [])
      .map((x: unknown): QuestionOption | undefined => {
        if (typeof x === 'string') {
          return x.trim() ? { label: x.trim() } : undefined;
        }
        const opt = x as { label?: unknown; description?: unknown } | null;
        const label = typeof opt?.label === 'string' ? opt.label.trim() : '';
        if (!label) {
          return undefined;
        }
        const description = typeof opt?.description === 'string' && opt.description.trim() ? opt.description.trim() : undefined;
        return { label, description };
      })
      .filter((x): x is QuestionOption => !!x && !OTHER.test(x.label)); // the UI adds "Other" itself
    if (options.length === 0) {
      throw new ToolError(`Question ${n} needs at least one option (the user can always type their own answer).`);
    }
    if (options.length > MAX_OPTIONS) {
      throw new ToolError(
        `Question ${n} has ${options.length} options; give at most ${MAX_OPTIONS} — the most likely answers, recommended first. The user can always type something else.`
      );
    }
    const header = typeof o.header === 'string' && o.header.trim() ? o.header.trim().slice(0, 30) : undefined;
    return { header, question, options };
  });
}

export const askUserTool: Tool<AskArgs> = {
  name: 'ask_user',
  description: `Ask the user one or more questions and wait for their answers. Use it when a decision genuinely belongs to the user and changes what you do — an ambiguous requirement, a choice between approaches with real trade-offs, confirming a risky step. Don't ask what you can find out yourself by reading the code. Ask up to ${MAX_QUESTIONS} related questions in one call. Each question gets ${MAX_OPTIONS === 2 ? '1–2' : `1–${MAX_OPTIONS}`} concrete options (recommended first); the user can always type their own answer instead, so never add an "Other" option.`,
  parameters: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        description: `1–${MAX_QUESTIONS} questions`,
        minItems: 1,
        maxItems: MAX_QUESTIONS,
        items: {
          type: 'object',
          properties: {
            header: { type: 'string', description: 'Very short topic label (1–3 words), e.g. "Database"' },
            question: { type: 'string', description: 'The full question, ending with "?"' },
            options: {
              type: 'array',
              description: `1–${MAX_OPTIONS} likely answers, recommended first`,
              minItems: 1,
              maxItems: MAX_OPTIONS,
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string', description: 'Short answer (1–5 words)' },
                  description: { type: 'string', description: 'What choosing it means (optional)' },
                },
                required: ['label'],
              },
            },
          },
          required: ['question', 'options'],
        },
      },
    },
    required: ['questions'],
  },
  risk: 'none',
  interactive: true,
  modes: ['ask', 'plan', 'agent'],
  summarize: a => {
    const n = Array.isArray(a.questions) ? a.questions.length : 1;
    return n === 1 ? 'Asked you a question' : `Asked you ${n} questions`;
  },
  async execute(a, ctx) {
    const questions = normalizeQuestions(a.questions);
    if (!ctx.askUser) {
      throw new ToolError('Questions cannot be shown here. Continue with sensible defaults and state your assumptions.');
    }
    const res = await ctx.askUser(questions);
    if (ctx.signal.aborted) {
      throw new ToolError('Cancelled by the user.');
    }
    if (res.dismissed) {
      const fb = res.feedback?.trim();
      return {
        content: `The user skipped the question${questions.length > 1 ? 's' : ''} without answering.${fb ? ` They said: "${fb}"` : ''} Don't ask the same thing again; continue with sensible defaults and state your assumptions, or stop if you cannot continue without an answer.`,
        meta: { dismissed: true },
      };
    }
    const lines = questions.map((q, i) => {
      const ans = res.answers[i];
      const text = !ans?.answer?.trim() ? '(no answer)' : ans.custom ? `"${ans.answer.trim()}" (their own answer)` : ans.answer.trim();
      return `${i + 1}. ${q.question}\n   → ${text}`;
    });
    return {
      content: `The user answered:\n${lines.join('\n')}`,
      meta: {
        answers: questions.map((q, i) => ({
          question: q.question,
          answer: res.answers[i]?.answer?.trim() ?? '',
          custom: res.answers[i]?.custom,
        })),
      },
    };
  },
};
