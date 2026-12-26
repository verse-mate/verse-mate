import {
  type ModerationJobName,
  RETRIES,
  moderationQueue,
} from "./moderation.queue";

export interface ModerationJobs {
  checkAgain(commentId: string): Promise<void>;
  checkReport(itemId: string): Promise<void>;
  tellTeam(itemId: string): Promise<void>;
}

const add = async (
  name: Exclude<ModerationJobName, "upkeep">,
  id: string,
): Promise<void> => {
  try {
    await moderationQueue.add(
      name,
      { id },
      { ...RETRIES[name], jobId: `${name}-${id}` },
    );
  } catch (error) {
    console.error("MODERATION_JOB_NOT_QUEUED", { name, id, error });
  }
};

export const moderationJobs: ModerationJobs = {
  checkAgain: (commentId) => add("check-comment", commentId),
  checkReport: (itemId) => add("check-report", itemId),
  tellTeam: (itemId) => add("notice", itemId),
};
