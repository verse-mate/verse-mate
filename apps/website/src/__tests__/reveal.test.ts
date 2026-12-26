import { afterEach, expect, it } from "bun:test";
import { revealOnScroll } from "../lib/reveal";

const SCREEN = 640;
const real = {
  window: globalThis.window,
  IntersectionObserver: globalThis.IntersectionObserver,
};

afterEach(() => Object.assign(globalThis, real));

const blockOf = (height: number) => {
  const classes = new Set<string>();
  const block = { height, classList: { add: (name: string) => classes.add(name) } };
  return { block: block as unknown as Element, classes };
};

function fillTheScreenWith() {
  class Observer {
    constructor(
      private readonly tell: (entries: unknown[]) => void,
      private readonly options: { threshold?: number; rootMargin: string },
    ) {}
    observe(target: { height: number }) {
      const cut = Number(/-(\d+)%/.exec(this.options.rootMargin)?.[1] ?? 0);
      const seen = Math.min(target.height, SCREEN * (1 - cut / 100));
      const isIntersecting =
        seen / target.height >= (this.options.threshold ?? 0);
      this.tell([{ target, isIntersecting }]);
    }
    unobserve() {}
    disconnect() {}
  }
  Object.assign(globalThis, {
    window: { matchMedia: () => ({ matches: false }) },
    IntersectionObserver: Observer,
  });
}

it("shows a block many screens tall, such as the privacy policy on a phone", () => {
  fillTheScreenWith();
  const { block, classes } = blockOf(8094);

  revealOnScroll([block]);

  expect(classes.has("is-visible")).toBe(true);
});
