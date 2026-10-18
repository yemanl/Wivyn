import { TaskConfirmationPreflightError } from './task-confirmations.js';
import { TaskConfirmationAdmissionResultSchema } from '@wivyn/contracts';
import type { ReviewedTaskAdmission, TaskSummary } from '@wivyn/contracts';

/** Only the custody preflight's definite bound error may claim not attempted. */
export async function captureTaskConfirmation(input: ReviewedTaskAdmission, confirm: (input: ReviewedTaskAdmission) => Promise<TaskSummary>) {
  try { return TaskConfirmationAdmissionResultSchema.parse(await confirm(input)); }
  catch (error) {
    if (!(error instanceof TaskConfirmationPreflightError)) throw error;
    return TaskConfirmationAdmissionResultSchema.parse({ input, code: 'confirmation_full', admission: 'not_attempted', persisted: false });
  }
}
