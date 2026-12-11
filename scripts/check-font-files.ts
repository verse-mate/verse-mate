#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const FONT_SIGNATURES = new Set([
  "774f4632",
  "774f4646",
  "00010000",
  "4f54544f",
  "74727565",
]);
const WOFF_SIGNATURES = new Set(["774f4632", "774f4646"]);
const ADMIN_FONT_FOLDERS = [
  "apps/frontend-next/public/assets/fonts",
  "packages/frontend-base/public/assets/fonts",
];

const tracked = execFileSync(
  "git",
  [
    "ls-files",
    "-z",
    "--",
    ":(icase)*.woff2",
    ":(icase)*.woff",
    ":(icase)*.ttf",
    ":(icase)*.otf",
  ],
  { encoding: "utf8" },
)
  .split("\0")
  .filter(Boolean);
const trackedSet = new Set(tracked);
const problems: string[] = [];

if (tracked.length === 0) {
  problems.push("no font files found, so nothing was checked");
}

for (const file of tracked) {
  const bytes = readFileSync(file);
  const signature = bytes.subarray(0, 4).toString("hex");
  if (!FONT_SIGNATURES.has(signature)) {
    problems.push(`${file}: not a font file`);
  } else if (
    WOFF_SIGNATURES.has(signature) &&
    (bytes.length < 12 || bytes.readUInt32BE(8) !== bytes.length)
  ) {
    problems.push(
      `${file}: truncated, its header length does not match its size`,
    );
  }
}

for (const folder of ADMIN_FONT_FOLDERS) {
  const css = readFileSync(`${folder}/fonts.css`, "utf8");
  for (const [, name] of css.matchAll(
    /url\(["']?\/assets\/fonts\/([^"')]+)["']?\)/g,
  )) {
    if (!trackedSet.has(`${folder}/${name}`)) {
      problems.push(
        `${folder}/fonts.css: ${name} is not a tracked font file in ${folder}`,
      );
    }
  }
}

const [primary, ...mirrors] = ADMIN_FONT_FOLDERS;
const listFolder = (folder: string) =>
  execFileSync("git", ["ls-files", "-z", "--", folder], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean)
    .map((path) => path.slice(folder.length + 1))
    .sort();
const primaryFiles = listFolder(primary);
for (const mirror of mirrors) {
  const mirrorFiles = listFolder(mirror);
  if (primaryFiles.join("\n") !== mirrorFiles.join("\n")) {
    problems.push(`${mirror} does not hold the same files as ${primary}`);
    continue;
  }
  for (const name of primaryFiles) {
    if (
      !readFileSync(`${primary}/${name}`).equals(
        readFileSync(`${mirror}/${name}`),
      )
    ) {
      problems.push(`${mirror}/${name} differs from ${primary}/${name}`);
    }
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log(`${tracked.length} font files checked`);
