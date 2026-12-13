/** Questions the agent asks the user (ask_user tool). Shared by core, hosts and the webview. */

export const MAX_QUESTIONS = 4;
export const MAX_OPTIONS = 2;

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface UserQuestion {
  /** very short label shown as a chip, e.g. "Database" */
  header?: string;
  question: string;
  /** 1–MAX_OPTIONS choices; the UI always adds a free-text "Other" */
  options: QuestionOption[];
}

export interface QuestionRequest {
  id: string;
  sessionId: string;
  callId: string;
  questions: UserQuestion[];
}

export interface QuestionAnswer {
  question: string;
  /** the chosen option label, or the user's own text */
  answer: string;
  /** true when the user wrote their own answer ("Other") */
  custom?: boolean;
}

export type QuestionResponse = { answers: QuestionAnswer[]; dismissed?: false } | { dismissed: true; feedback?: string };
