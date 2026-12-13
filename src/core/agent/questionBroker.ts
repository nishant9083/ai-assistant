import type { QuestionRequest, QuestionResponse } from '../protocol/questions';
import { RequestBroker } from '../util/requestBroker';

/** Pending ask_user questions; an aborted turn dismisses them. */
export class QuestionBroker extends RequestBroker<QuestionRequest, QuestionResponse> {
  constructor() {
    super(() => ({ dismissed: true, feedback: 'Cancelled by the user.' }));
  }
}
