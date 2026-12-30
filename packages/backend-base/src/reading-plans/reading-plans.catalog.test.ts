import { describe, expect, it } from "bun:test";
import {
  loadDevotionals,
  loadReadingPlanSeed,
} from "database/data/reading-plans/load";
import { contractApp } from "../contract/contract-app";
import { OPENAPI_SPEC_PATH, openapiDocs } from "../contract/openapi-document";

const app = contractApp().use(openapiDocs());

const get = async (path: string) => {
  const response = await app.handle(new Request(`http://localhost${path}`));
  return { status: response.status, body: (await response.json()) as any };
};

describe("the reading plan catalog", () => {
  it("lists every seeded plan in its shelves, in order", async () => {
    const { plans, shelves } = loadReadingPlanSeed();
    const { status, body } = await get("/reading-plans/catalog?lang=en");
    expect(status).toBe(200);
    expect(
      body.shelves.map((shelf: { slug: string; plans: { slug: string }[] }) => [
        shelf.slug,
        shelf.plans.map((plan) => plan.slug),
      ]),
    ).toEqual(shelves.map((shelf) => [shelf.slug, shelf.plans]));
    const listed = new Set(
      body.shelves.flatMap((shelf: { plans: { slug: string }[] }) =>
        shelf.plans.map((plan) => plan.slug),
      ),
    );
    expect(plans.every((plan) => listed.has(plan.slug))).toBe(true);
  });

  it("serves the English plans to a reader whose app is in Spanish", async () => {
    const english = await get("/reading-plans/catalog?lang=en");
    const spanish = await get("/reading-plans/catalog?lang=es");
    expect(spanish.body).toEqual(english.body);
  });

  it("finds The Gospels in 30 Days when searching for gospels", async () => {
    const { status, body } = await get("/reading-plans/search?q=gospels");
    expect(status).toBe(200);
    expect(body.plans).toContainEqual({
      slug: "gospels-in-30-days",
      title: "The Gospels in 30 Days",
      duration_days: 30,
      cover_style: "ink",
    });
  });

  it("matches only plans that contain every word", async () => {
    const { body } = await get("/reading-plans/search?q=gospels%20xylophone");
    expect(body.plans).toEqual([]);
  });

  it("reads % and _ in a search as plain characters", async () => {
    for (const q of ["%25", "_", "gospel_"]) {
      const { status, body } = await get(`/reading-plans/search?q=${q}`);
      expect(status).toBe(200);
      expect(body.plans).toEqual([]);
    }
  });

  it("returns a plan with its days, each day's devotional first and then its labelled passages", async () => {
    const { status, body } = await get("/reading-plans/plans/bible-in-a-year");
    expect(status).toBe(200);
    expect(body.days).toHaveLength(365);
    expect(body.days[0]).toMatchObject({
      day_number: 1,
      title: "Genesis 1-3",
      devotional: {
        text: loadDevotionals().find((d) => d.slug === "bible-in-a-year")?.days[
          "1"
        ].text,
        credit: "VerseMate",
      },
    });
    expect(
      body.days[0].segments.map((s: { label: string }) => s.label),
    ).toEqual(["Devotional", "Genesis 1", "Genesis 2", "Genesis 3"]);
  });

  it("answers 404 for a plan that does not exist", async () => {
    const { status } = await get("/reading-plans/plans/no-such-plan");
    expect(status).toBe(404);
  });

  it("publishes the routes in the OpenAPI document", async () => {
    const { body } = await get(OPENAPI_SPEC_PATH);
    expect(Object.keys(body.paths)).toEqual(
      expect.arrayContaining([
        "/reading-plans/catalog",
        "/reading-plans/search",
        "/reading-plans/plans/{slug}",
      ]),
    );
  });
});
