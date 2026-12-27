import { useEffect } from "react";
import { revealOnScroll } from "@/lib/reveal";

/**
 * Fades in `.coach-page [data-reveal]` sections as they scroll into view, the
 * same as the coach landing page (globals.css hides them until `.is-visible`).
 */
export default function useCoachReveal() {
  useEffect(() => {
    return revealOnScroll([
      ...document.querySelectorAll(".coach-page [data-reveal]"),
    ]);
  }, []);
}
