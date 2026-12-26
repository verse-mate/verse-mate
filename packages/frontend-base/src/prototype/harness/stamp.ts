import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "oxc-parser";

type Node = {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
};

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Node).type === "string";

export function stampJsx(
  code: string,
  filename: string,
  label: string,
): string {
  const { program, errors } = parseSync(filename, code);
  if (errors.length) return code;
  const lineStarts = [0];
  for (let i = code.indexOf("\n"); i !== -1; i = code.indexOf("\n", i + 1))
    lineStarts.push(i + 1);
  const lineAt = (offset: number) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((lineStarts[mid] as number) <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
  const inserts: { at: number; text: string }[] = [];
  const pending: unknown[] = [program];
  while (pending.length) {
    const node = pending.pop();
    if (Array.isArray(node)) for (const item of node) pending.push(item);
    else if (isNode(node)) {
      const name = node.name as Node & { name?: string };
      const attributes = node.attributes as
        | { type: string; name?: { name?: string } }[]
        | undefined;
      if (
        node.type === "JSXOpeningElement" &&
        name.type === "JSXIdentifier" &&
        /^[a-z]/.test(name.name ?? "") &&
        !attributes?.some(
          (a) => a.type === "JSXAttribute" && a.name?.name === "data-src",
        )
      )
        inserts.push({
          at: name.end,
          text: ` data-src={${JSON.stringify(`${label}:${lineAt(node.start)}`)}}`,
        });
      for (const value of Object.values(node))
        if (typeof value === "object" && value !== null) pending.push(value);
    }
  }
  const parts: string[] = [];
  let last = 0;
  for (const { at, text } of inserts.sort((a, b) => a.at - b.at)) {
    parts.push(code.slice(last, at), text);
    last = at;
  }
  parts.push(code.slice(last));
  return parts.join("");
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });

export function trackedLabels(
  cwd: string,
): (file: string) => string | undefined {
  const root = realpathSync(git(cwd, "rev-parse", "--show-toplevel").trim());
  const tracked = new Set(
    git(root, "ls-files", "-z").split("\0").filter(Boolean),
  );
  return (file) => {
    let real: string;
    try {
      real = realpathSync(file);
    } catch {
      return undefined;
    }
    const rel = relative(root, real);
    if (
      rel === ".." ||
      rel.startsWith(`..${sep}`) ||
      isAbsolute(rel) ||
      rel.split(sep).includes("node_modules")
    )
      return undefined;
    const posix = rel.split(sep).join("/");
    return tracked.has(posix) ? posix : undefined;
  };
}

const harnessDir = `${realpathSync(fileURLToPath(new URL(".", import.meta.url)))}${sep}`;

export function prototypeStamps() {
  let labelOf: (file: string) => string | undefined = () => undefined;
  return {
    name: "prototype-stamps",
    enforce: "pre" as const,
    apply: (_config: unknown, env: { command: string }) =>
      env.command === "build" && Boolean(process.env.PROTOTYPE_BASE_URL),
    configResolved(config: { root: string }) {
      labelOf = trackedLabels(config.root);
    },
    transform(code: string, id: string) {
      const file = id.split("?")[0] as string;
      if (!/\.[jt]sx$/.test(file)) return null;
      const label = labelOf(file);
      if (!label || file.startsWith(harnessDir)) return null;
      const out = stampJsx(code, file, label);
      return out === code ? null : { code: out, map: null };
    },
  };
}
