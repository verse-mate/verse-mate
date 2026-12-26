export function revealOnScroll(blocks: Element[]): () => void {
  const show = (block: Element) => block.classList.add("is-visible");

  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    blocks.forEach(show);
    return () => {};
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        show(target);
        observer.unobserve(target);
      }
    },
    { rootMargin: "0px 0px -8% 0px" },
  );
  blocks.forEach((block) => observer.observe(block));
  return () => observer.disconnect();
}
