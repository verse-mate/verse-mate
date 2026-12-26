import { useEffect, useRef } from "react";
import { cn } from "@/lib/cn";
import { revealOnScroll } from "@/lib/reveal";

type RevealProps = {
  children: React.ReactNode;
  className?: string;
  /** Stagger delay in ms (applied via transition-delay). */
  delayMs?: number;
};

/**
 * Subtle scroll-reveal. The hidden/visible styling lives in globals.css
 * gated behind the `.js` html class, so users without JS (and those who
 * prefer reduced motion) always see fully-rendered content — no blank flash.
 */
export default function Reveal({ children, className, delayMs = 0 }: RevealProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (ref.current) return revealOnScroll([ref.current]);
  }, []);

  return (
    <div
      ref={ref}
      data-reveal
      style={delayMs ? { transitionDelay: `${delayMs}ms` } : undefined}
      className={cn(className)}
    >
      {children}
    </div>
  );
}
