import { afterAll, beforeAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const CHECK = resolve(
  import.meta.dir,
  "../../../../../../scripts/check-admin-colors.ts",
);
const ADMIN = "packages/frontend-base/src/ui/admin";

let copy: string;

beforeAll(() => {
  copy = mkdtempSync(join(tmpdir(), "admin-colors-"));
  Bun.spawnSync(["git", "init", "-q"], { cwd: copy });
});

afterAll(() => rmSync(copy, { recursive: true, force: true }));

const check = (name: string, code: string) => {
  const file = `${ADMIN}/Users/${name}`;
  mkdirSync(dirname(join(copy, file)), { recursive: true });
  writeFileSync(join(copy, file), code);
  const { stderr, exitCode } = Bun.spawnSync(["bun", CHECK], { cwd: copy });
  rmSync(join(copy, file));
  const reported = stderr
    .toString()
    .split("\n")
    .filter((line) => line.startsWith(file))
    .map((line) => line.slice(file.length));
  return { reported, exitCode };
};

it.each([
  ["a hex colour", "page.module.css", ".a { color: #b09a6d; }", "#b09a6d"],
  ["a colour function", "page.module.css", ".a { fill: rgb(0 0 0); }", "rgb("],
  [
    "a colour by name",
    "page.module.css",
    ".a { border: 1px solid red; }",
    "red",
  ],
  [
    "a variable of another part of the site",
    "page.module.css",
    ".a { color: var(--dust-90); }",
    "var(--dust-90",
  ],
  [
    "a colour on the line after its property",
    "page.module.css",
    ".a { background:\nred; }",
    "red",
    3,
  ],
  [
    "a colour in a component",
    "Page.tsx",
    'const a = { color: "white" };',
    "white",
  ],
] as [string, string, string, string, number?][])(
  "stops %s",
  (_what, name, code, written, line = 2) => {
    expect(check(name, `\n${code}\n`)).toEqual({
      reported: [`:${line}: ${written}`],
      exitCode: 1,
    });
  },
);

it("lets the admin's own variables through, and words that only look like a colour", () => {
  expect(
    check(
      "Page.tsx",
      'const a = { color: "var(--admin-text)" };\nconst title = "Red Sea";\n',
    ).reported,
  ).toEqual([]);
});
