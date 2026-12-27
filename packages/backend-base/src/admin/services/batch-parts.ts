import { ApiError, NotFoundError } from "../../common/errors";

export class NothingToWrite extends NotFoundError {
  code = "NOTHING_TO_WRITE";
}

export class UnconfirmedStart extends ApiError {
  status = 502;
  code = "UNCONFIRMED_START";

  constructor(openaiBatchId?: string) {
    super(
      openaiBatchId
        ? `It started at OpenAI as ${openaiBatchId}, but it could not be saved here. Cancel it at OpenAI before you start it again.`
        : "It could not be confirmed that it started. Look for it at OpenAI before you start it again.",
    );
  }
}

export const PARENT_TYPES = [
  "bible",
  "rephrase-bible",
  "translate-bible",
  "topic-explanations-parent",
  "topic-translate-all",
  "auto-highlight-bible",
];

export const RUNNING = [
  "validating",
  "in_progress",
  "finalizing",
  "failed_to_cancel",
];

export const CANCEL_ASKED = [
  "cancelling",
  "cancelled",
  "partially_cancelled",
  "failed_to_cancel",
];

const ANSWERED = ["completed", "partial_failure", "failed"];

export const FINAL = [...ANSWERED, "cancelled", "expired"];

export const WORTH_SAVING = [...ANSWERED, "expired"];

export const NOT_KNOWN = "OpenAI no longer knows this batch.";
export const NO_ANSWER = "OpenAI did not answer. Try again in a few minutes.";
export const NO_ANSWER_FOR_HOURS =
  "OpenAI has not answered about this batch for hours. Monitor it to check again.";
export const NOT_SAVED =
  "What OpenAI wrote could not be saved. Monitor this batch to try again.";

export const TOO_LATE =
  "It is more than a week old and was never saved, so what OpenAI wrote is not used. Create it again if you need it.";

export const PASSING_REASONS = [NO_ANSWER_FOR_HOURS, NOT_SAVED];

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export const isTooLateToSave = (createdAt: Date) =>
  Date.now() - createdAt.getTime() > WEEK_MS;

export const isSettled = ({
  status,
  explanations_processed,
}: { status: string; explanations_processed: boolean }) =>
  explanations_processed && FINAL.includes(status);

export interface PartName {
  name: string;
  bookId?: number;
  bookName?: string;
  topicId?: string;
  topicName?: string;
}

export type PartResult =
  | ({ success: true } & Record<string, unknown>)
  | ({
      success: false;
      skipped?: true;
      unconfirmed?: true;
      error: string;
    } & PartName);

const NOT_STARTED = "It could not be started.";
const NOTHING_NEW = "There is nothing new to write.";

export const reasonOf = (error: unknown) =>
  error instanceof UnconfirmedStart ||
  (error instanceof ApiError && error.status < 500)
    ? error.message
    : NOT_STARTED;

export async function startPart(
  part: PartName,
  start: () => Promise<any>,
): Promise<PartResult> {
  try {
    const batch = await start();
    return batch && !batch.skipped
      ? { ...batch, success: true }
      : { success: false, skipped: true, ...part, error: NOTHING_NEW };
  } catch (error) {
    if (error instanceof NothingToWrite)
      return { success: false, skipped: true, ...part, error: error.message };
    console.error(`[BATCH] ${part.name} did not start:`, error);
    return {
      success: false,
      ...(error instanceof UnconfirmedStart && { unconfirmed: true }),
      ...part,
      error: reasonOf(error),
    };
  }
}

export const failuresIn = (results: PartResult[]) =>
  results.flatMap((result) =>
    result.success || result.skipped ? [] : [`${result.name}: ${result.error}`],
  );
