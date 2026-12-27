"use client";

import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useRef } from "react";
import { SectionMenu } from "./SectionMenu";
import { SessionEnded } from "./SessionEnded";
import { useFrame } from "./frame-context";
import styles from "./frame.module.css";

export interface SectionPageProps {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}

function useFocusOnArrival() {
  const heading = useRef<HTMLHeadingElement>(null);
  const { shownAddress } = useFrame();
  const pathname = usePathname();

  useEffect(() => {
    if (shownAddress.current === pathname) return;
    shownAddress.current = pathname;
    heading.current?.focus({ preventScroll: true });
  }, [pathname, shownAddress]);

  return heading;
}

export function SectionPage({ title, action, children }: SectionPageProps) {
  const heading = useFocusOnArrival();

  return (
    <>
      <header className={styles.bar}>
        <SectionMenu />
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {action}
      </header>
      <main id="main" tabIndex={-1} className={styles.main}>
        <SessionEnded />
        {children}
      </main>
    </>
  );
}
