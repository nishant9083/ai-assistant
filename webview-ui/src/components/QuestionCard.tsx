import { useRef, useState } from 'react';
import type { QuestionAnswer, QuestionRequest, QuestionResponse } from '../../../src/core/protocol/questions';
import { post } from '../vscode';

type Choice = { kind: 'option'; index: number } | { kind: 'other' } | undefined;

/** Questions from ask_user: each with its options plus a free-text "Other". */
export function QuestionCard({ request }: { request: QuestionRequest }) {
  const qs = request.questions;
  const [choices, setChoices] = useState<Choice[]>(() => qs.map(() => undefined));
  const [texts, setTexts] = useState<string[]>(() => qs.map(() => ''));
  const otherRefs = useRef<(HTMLInputElement | null)[]>([]);

  const answered = (i: number) => {
    const c = choices[i];
    return c?.kind === 'option' || (c?.kind === 'other' && texts[i].trim() !== '');
  };
  const complete = qs.every((_, i) => answered(i));

  const respond = (response: QuestionResponse) => post({ type: 'question_response', id: request.id, response });
  const submit = () => {
    if (!complete) {
      return;
    }
    const answers: QuestionAnswer[] = qs.map((q, i) => {
      const c = choices[i]!;
      return c.kind === 'option'
        ? { question: q.question, answer: q.options[c.index].label }
        : { question: q.question, answer: texts[i].trim(), custom: true };
    });
    respond({ answers });
  };

  const choose = (i: number, c: Choice) => {
    setChoices(prev => prev.map((x, j) => (j === i ? c : x)));
    if (c?.kind === 'other') {
      setTimeout(() => otherRefs.current[i]?.focus(), 0);
    }
  };

  return (
    <div className="questions" onKeyDown={e => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && submit()}>
      <div className="approval-head">
        <span className="codicon codicon-question" />
        <strong>{qs.length > 1 ? `${qs.length} questions for you` : 'A question for you'}</strong>
      </div>

      {qs.map((q, i) => (
        <fieldset key={i} className="question">
          <legend>
            {q.header && <span className="question-header">{q.header}</span>}
            <span className="question-text">{q.question}</span>
          </legend>
          <div className="question-options" role="radiogroup">
            {q.options.map((o, k) => {
              const selected = choices[i]?.kind === 'option' && (choices[i] as { index: number }).index === k;
              return (
                <button
                  key={k}
                  role="radio"
                  aria-checked={selected}
                  className={`question-option${selected ? ' selected' : ''}`}
                  onClick={() => choose(i, { kind: 'option', index: k })}
                >
                  <span className={`codicon ${selected ? 'codicon-pass-filled' : 'codicon-circle-large'}`} />
                  <span className="option-body">
                    <span className="option-label">{o.label}</span>
                    {o.description && <span className="option-desc">{o.description}</span>}
                  </span>
                </button>
              );
            })}
            <div
              role="radio"
              aria-checked={choices[i]?.kind === 'other'}
              className={`question-option other${choices[i]?.kind === 'other' ? ' selected' : ''}`}
              onClick={() => choices[i]?.kind !== 'other' && choose(i, { kind: 'other' })}
            >
              <span className={`codicon ${choices[i]?.kind === 'other' ? 'codicon-pass-filled' : 'codicon-circle-large'}`} />
              <input
                ref={el => {
                  otherRefs.current[i] = el;
                }}
                placeholder="Other — type your own answer"
                value={texts[i]}
                onFocus={() => choices[i]?.kind !== 'other' && choose(i, { kind: 'other' })}
                onChange={e => {
                  const v = e.target.value;
                  setTexts(prev => prev.map((x, j) => (j === i ? v : x)));
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                    e.preventDefault();
                    submit();
                  }
                }}
              />
            </div>
          </div>
        </fieldset>
      ))}

      <div className="approval-actions">
        <button
          className="btn"
          disabled={!complete}
          onClick={submit}
          title={complete ? 'Send your answers (Ctrl+Enter)' : 'Answer every question first'}
        >
          Submit
        </button>
        <span className="spacer" />
        <button className="btn secondary" onClick={() => respond({ dismissed: true })} title="Let the agent continue without answers">
          Skip
        </button>
      </div>
    </div>
  );
}

/** Answered questions, shown in place of the card afterwards (also for saved chats). */
export function AnsweredQuestions({ answers, dismissed }: { answers?: QuestionAnswer[]; dismissed?: boolean }) {
  if (dismissed || !answers?.length) {
    return <div className="answers muted">Skipped — the agent continued without answers.</div>;
  }
  return (
    <ul className="answers">
      {answers.map((a, i) => (
        <li key={i}>
          <span className="muted">{a.question}</span>
          <span className="answer">
            <span className="codicon codicon-arrow-right" /> {a.answer}
            {a.custom && <span className="tag">own answer</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
