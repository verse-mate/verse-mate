import { describe, expect, it } from "bun:test";

import { safeDbError } from "./safe-db-error";

describe("safeDbError", () => {
  it("keeps what locates a database error and drops the row values it carries", () => {
    const secret = `note-${crypto.randomUUID()}`;
    const error = Object.assign(
      new Error(
        'null value in column "chapter_id" violates not-null constraint',
      ),
      {
        code: "23502",
        table: "notes",
        constraint: undefined,
        detail: `Failing row contains (1, null, ${secret}).`,
        parameters: [secret],
      },
    );

    const logged = safeDbError(error);

    expect(logged).toMatchObject({
      message: 'null value in column "chapter_id" violates not-null constraint',
      code: "23502",
      table: "notes",
    });
    expect(Bun.inspect(logged)).not.toContain(secret);
  });
});
