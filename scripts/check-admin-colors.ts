#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const ADMIN = "packages/frontend-base/src/ui/admin";
const STILL_TO_MOVE = [
  "AudioManagement",
  "AutoHighlights",
  "BatchOperations",
  "DailyVerses",
  "ExplanationRegeneration",
  "Explanations",
  "FeatureFlags",
  "Notifications",
  "Playground",
  "PromptManagement",
  "Topics",
  "UserManagement",
];

const HEX = /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})\b/gi;
const COLOR_FUNCTION =
  /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color(?:-mix)?)\(/gi;
const TOKEN_OF_ANOTHER_PLACE = /var\(\s*--(?!admin-|radix-)[\w-]+/g;
const COLOR_PROPERTY =
  /\b(?:color|background|border|outline|fill|stroke|(?:box|text)-?shadow|caret|accent)[\w-]*["']?\s*[:=]\s*([^;\n]*)/gi;
const NAMED_COLOR =
  /(?<![\w-])(?:white|black|gr[ae]y|silver|red|maroon|crimson|tomato|orange|gold|yellow|green|lime|teal|cyan|aqua|blue|navy|indigo|purple|violet|magenta|fuchsia|pink|brown|beige|ivory|(?:light|dark|medium|pale|deep|royal|steel|sky|slate|dim|white|ghost|antique)[a-z]+)(?![\w-])/gi;

const colorsWrittenIn = (line: string) => [
  ...[HEX, COLOR_FUNCTION, TOKEN_OF_ANOTHER_PLACE].flatMap(
    (pattern) => line.match(pattern) ?? [],
  ),
  ...[...line.matchAll(COLOR_PROPERTY)].flatMap(
    ([, value]) => value.match(NAMED_COLOR) ?? [],
  ),
];

const files = execFileSync(
  "git",
  ["ls-files", "-z", "-co", "--exclude-standard", "--", ADMIN],
  { encoding: "utf8" },
)
  .split("\0")
  .filter((file) => /\.(?:css|tsx?)$/.test(file) && !/\.test\./.test(file));

const problems: string[] = [];
const sectionsWithColors = new Set<string>();

if (files.length === 0) {
  problems.push(`no file under ${ADMIN}, so nothing was checked`);
}

for (const file of files) {
  const section = file.slice(ADMIN.length + 1).split("/")[0];
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, index) => {
      const written = colorsWrittenIn(line);
      if (!written.length) return;
      sectionsWithColors.add(section);
      if (!STILL_TO_MOVE.includes(section)) {
        problems.push(`${file}:${index + 1}: ${written.join(", ")}`);
      }
    });
}

for (const section of STILL_TO_MOVE) {
  if (!sectionsWithColors.has(section)) {
    problems.push(
      `${section} writes no colour any more, so take it off the list of sections still to move`,
    );
  }
}

if (problems.length) {
  console.error(
    `Colours of the staff admin come from the --admin- variables of packages/frontend-base/styles/admin.css:\n${problems.join("\n")}`,
  );
  process.exit(1);
}
console.log(
  `${files.length} files of the staff admin, ${STILL_TO_MOVE.length} sections still to move`,
);
