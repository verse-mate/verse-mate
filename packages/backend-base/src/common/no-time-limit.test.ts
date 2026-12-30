import { afterAll, describe, expect, it } from "bun:test";
import { Elysia } from "elysia";
import { noTimeLimit } from "./no-time-limit";

const answerLate = async () => {
  await Bun.sleep(6000);
  return "done";
};

describe("a request that takes longer than the server waits", () => {
  const app = new Elysia({ serve: { idleTimeout: 1 } })
    .get("/short", answerLate)
    .get("/long", answerLate, { beforeHandle: noTimeLimit })
    .listen({ port: 0, hostname: "127.0.0.1" });

  afterAll(() => app.stop(true));

  it("is only answered where the limit was lifted", async () => {
    const answer = (path: string) =>
      fetch(`http://127.0.0.1:${app.server?.port}${path}`).then(
        (response) => response.text(),
        () => "dropped",
      );

    expect(await Promise.all([answer("/short"), answer("/long")])).toEqual([
      "dropped",
      "done",
    ]);
  }, 15_000);
});
