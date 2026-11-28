import type { ApprovalDecision, ApprovalRequest } from '../protocol/permissions';
import { RequestBroker } from '../util/requestBroker';

/** Pending tool approvals; an aborted turn denies them. */
export class ApprovalBroker extends RequestBroker<ApprovalRequest, ApprovalDecision> {
  constructor() {
    super(() => ({ action: 'deny', feedback: 'Cancelled by the user.' }));
  }
}
