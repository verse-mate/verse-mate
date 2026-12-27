#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const ADMIN = "packages/frontend-base/src/ui/admin";

const HEX = /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})\b/gi;
const COLOR_FUNCTION =
  /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color(?:-mix)?)\(/gi;
const TOKEN_OF_ANOTHER_PLACE = /var\(\s*--(?!admin-|radix-)[\w-]+/g;
const COLOR_PROPERTY =
  /\b(?:color|background|border|outline|fill|stroke|(?:box|text)-?shadow|caret|accent)[\w-]*["']?\s*[:=]\s*/
    .source;
const VALUE_IN_CSS = new RegExp(`${COLOR_PROPERTY}([^;}]*)`, "gi");
const VALUE_IN_CODE = new RegExp(`${COLOR_PROPERTY}([^;\\n]*)`, "gi");
const NAMED_COLOR =
  /(?<![\w-])(?:white|black|gr[ae]y|silver|red|maroon|crimson|tomato|orange|gold|yellow|green|lime|teal|cyan|aqua|blue|navy|indigo|purple|violet|magenta|fuchsia|pink|brown|beige|ivory|(?:light|dark|medium|pale|deep|royal|steel|sky|slate|dim|white|ghost|antique)[a-z]+)(?![\w-])/gi;

interface Written {
  at: number;
  color: string;
}

const found = (text: string, pattern: RegExp, from = 0): Written[] =>
  [...text.matchAll(pattern)].map((match) => ({
    at: from + match.index,
    color: match[0],
  }));

const colorsWrittenIn = (file: string, text: string): Written[] => [
  ...[HEX, COLOR_FUNCTION, TOKEN_OF_ANOTHER_PLACE].flatMap((pattern) =>
    found(text, pattern),
  ),
  ...[
    ...text.matchAll(file.endsWith(".css") ? VALUE_IN_CSS : VALUE_IN_CODE),
  ].flatMap(({ index, 0: whole, 1: value }) =>
    found(value, NAMED_COLOR, index + whole.length - value.length),
  ),
];

const byLine = (text: string, written: Written[]) => {
  const lines = new Map<number, string[]>();
  for (const { at, color } of written) {
    const line = text.slice(0, at).split("\n").length;
    lines.set(line, [...(lines.get(line) ?? []), color]);
  }
  return [...lines].sort(([one], [other]) => one - other);
};

const files = execFileSync(
  "git",
  ["ls-files", "-z", "-co", "--exclude-standard", "--", ADMIN],
  { encoding: "utf8" },
)
  .split("\0")
  .filter((file) => /\.(?:css|tsx?)$/.test(file) && !/\.test\./.test(file));

const problems: string[] = [];

if (files.length === 0) {
  problems.push(`no file under ${ADMIN}, so nothing was checked`);
}

for (const file of files) {
  const text = readFileSync(file, "utf8");
  for (const [line, colors] of byLine(text, colorsWrittenIn(file, text)))
    problems.push(`${file}:${line}: ${colors.join(", ")}`);
}

if (problems.length) {
  console.error(
    `Colours of the staff admin come from the --admin- variables of packages/frontend-base/styles/admin.css:\n${problems.join("\n")}`,
  );
  process.exit(1);
}
console.log(`${files.length} files of the staff admin write no colour`);
