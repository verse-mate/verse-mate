import { Queue } from "bullmq";
import bullmqRedisConnection from "../../shared/bullmq-redis";

export const FRIEND_NOTICES_QUEUE = "friend-notices";

export type News =
  | { kind: "joined"; group_id: string; person_id: string }
  | { kind: "read"; group_id: string; person_id: string; day_number: number }
  | { kind: "wrote"; comment_id: string };

export const friendNoticesQueue = new Queue<News>(FRIEND_NOTICES_QUEUE, {
  connection: bullmqRedisConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 30_000 },
    removeOnComplete: true,
    removeOnFail: 50,
  },
});

export const noticeJobs = {
  async tell(news: News): Promise<void> {
    try {
      await friendNoticesQueue.add(news.kind, news);
    } catch (error) {
      console.error("FRIEND_NOTICE_NOT_QUEUED", { kind: news.kind, error });
    }
  },
};
