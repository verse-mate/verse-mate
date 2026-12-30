import { expect, it } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { SECTIONS, nameOf } from "frontend-base/src/ui/admin/frame/sections";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import AdminPage from "./page";

const pages = readdirSync(import.meta.dir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !entry.name.startsWith("["))
  .map(({ name }) => name);

it("has one page for each section of the list, named after it", async () => {
  expect(pages.sort()).toEqual(SECTIONS.map(({ slug }) => slug).sort());
  for (const slug of pages) {
    expect(existsSync(`${import.meta.dir}/${slug}/page.tsx`)).toBe(true);
    const { metadata } = await import(
      existsSync(`${import.meta.dir}/${slug}/layout.tsx`)
        ? `./${slug}/layout`
        : `./${slug}/page`
    );
    expect(metadata.title).toBe(nameOf(slug));
  }
});

it("opens on the queue of Moderation", () => {
  let sentTo: unknown;
  try {
    AdminPage();
  } catch (redirect) {
    sentTo = getURLFromRedirectError(redirect as never);
  }
  expect(sentTo).toBe("/admin/moderation");
});
