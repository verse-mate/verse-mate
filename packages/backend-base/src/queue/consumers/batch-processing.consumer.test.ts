import { describe, expect, it } from "bun:test";
import { NOT_SAVED } from "../../admin/services/batch-parts";
import { saving } from "./batch-processing.consumer";

const attempt = async (attemptsMade: number) => {
  const givenUp: unknown[] = [];
  const save = saving({
    processBatch: async () => {
      throw new Error("timed out");
    },
    giveUpOn: async (...asked: unknown[]) => {
      givenUp.push(asked);
    },
  });
  await expect(
    save({
      data: { batchId: "one", outputFileId: "file-one" },
      attemptsMade,
      opts: { attempts: 5 },
    }),
  ).rejects.toThrow("timed out");
  return givenUp;
};

describe("saving what a batch wrote", () => {
  it("calls the batch failed only when the last try is over", async () => {
    expect(await attempt(3)).toEqual([]);
    expect(await attempt(4)).toEqual([["one", NOT_SAVED]]);
  });
});
