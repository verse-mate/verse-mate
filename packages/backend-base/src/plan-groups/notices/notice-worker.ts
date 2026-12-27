import { Worker } from "bullmq";
import { db as Database } from "database";
import bullmqRedisConnection from "../../shared/bullmq-redis";
import { FriendNotices } from "./friend-notices";
import { FRIEND_NOTICES_QUEUE, type News } from "./notice-jobs";

export const friendNoticesWorker = new Worker<News>(
  FRIEND_NOTICES_QUEUE,
  ({ data }) => new FriendNotices(Database).tell(data),
  { connection: bullmqRedisConnection, concurrency: 5, autorun: false },
);

friendNoticesWorker.on("failed", (job, error) => {
  console.error(`[FRIEND-NOTICES] ${job?.name} failed:`, error.message);
});
