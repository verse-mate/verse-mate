import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dir, "..");
const GOOGLE_FONT_IMPORT = /from\s+["'](@next|next)\/font\/google["']/;

const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(
  (path) => /\.(ts|tsx)$/.test(path) && !path.startsWith("__tests__"),
);

describe("website fonts", () => {
  it("come from files in the repo, never from Google Fonts at build time", () => {
    expect(sources.length).toBeGreaterThan(0);
    const fetching = sources
      .filter((path) => GOOGLE_FONT_IMPORT.test(readFileSync(join(SRC, path), "utf8")))
      .map((path) => relative(SRC, join(SRC, path)));
    expect(fetching).toEqual([]);
  });
});
