import { ApiError, NotFoundError } from "../../common/errors";

export class NothingToWrite extends NotFoundError {
  code = "NOTHING_TO_WRITE";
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

export interface PartName {
  name: string;
  bookId?: number;
  bookName?: string;
  topicId?: string;
  topicName?: string;
}

export type PartResult =
  | ({ success: true } & Record<string, unknown>)
  | ({ success: false; skipped?: true; error: string } & PartName);

const NOT_STARTED = "It could not be started.";
const NOTHING_NEW = "There is nothing new to write.";

export const reasonOf = (error: unknown) =>
  error instanceof ApiError && error.status < 500 ? error.message : NOT_STARTED;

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
    return { success: false, ...part, error: reasonOf(error) };
  }
}

export const failuresIn = (results: PartResult[]) =>
  results.flatMap((result) =>
    result.success || result.skipped ? [] : [`${result.name}: ${result.error}`],
  );
