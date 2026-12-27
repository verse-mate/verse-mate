import { describe, expect, it } from "bun:test";
import { following } from "./batch-monitoring.consumer";

const MINUTE = 60_000;

const follow = async (data: any, answers: Record<string, unknown>) => {
  const added: any[] = [];
  const givenUp: string[] = [];
  const answer = (name: string) => async () => {
    const found = answers[name];
    if (found instanceof Error) throw found;
    return found as any;
  };
  await following(
    {
      monitorBibleBatch: answer("monitor"),
      getBatchSummary: answer("summary"),
      checkBatch: answer("check"),
      giveUpOn: async (id: string) => {
        givenUp.push(id);
      },
    },
    {
      add: async (_name: string, again: any, options: any) => {
        added.push({ ...again, delay: options.delay });
        return {} as any;
      },
    } as any,
  )({ data });
  return { added, givenUp };
};

describe("following a batch", () => {
  it("looks again until it is over", async () => {
    const running = await follow(
      { batchId: "one", missed: 4 },
      { check: "in_progress" },
    );
    const over = await follow({ batchId: "one" }, { check: "completed" });

    expect(running.added).toMatchObject([
      { batchId: "one", missed: 0, delay: 5 * MINUTE },
    ]);
    expect(over.added).toEqual([]);
  });

  it("waits longer each time there is no answer, and gives up after ten in a row", async () => {
    const noAnswer = { check: "no answer" };
    const third = await follow({ batchId: "one", missed: 2 }, noAnswer);
    const tenth = await follow({ batchId: "one", missed: 9 }, noAnswer);

    expect(third.added).toMatchObject([{ missed: 3, delay: 4 * MINUTE }]);
    expect(tenth).toEqual({ added: [], givenUp: ["one"] });
  });

  it("keeps following a whole Bible that could not be checked", async () => {
    const parent = { batchId: "parent-7", isParent: true };
    const noAnswer = await follow(parent, {
      monitor: { success: false, noAnswer: true },
      summary: { aggregate_status: "completed" },
    });
    const noDatabase = await follow(parent, {
      monitor: { success: true },
      summary: new Error("connection refused"),
    });
    const over = await follow(parent, {
      monitor: { success: true },
      summary: { aggregate_status: "partial_failure" },
    });
    const gone = await follow(parent, { monitor: { success: false } });

    expect(noAnswer.added).toMatchObject([{ batchId: "parent-7" }]);
    expect(noDatabase.added).toMatchObject([{ batchId: "parent-7" }]);
    expect(over.added).toEqual([]);
    expect(gone.added).toEqual([]);
  });
});
