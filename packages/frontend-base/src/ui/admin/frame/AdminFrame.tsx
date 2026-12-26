"use client";

import { whenSessionEnds } from "backend-api";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Account } from "./Account";
import { Logo } from "./Logo";
import { SectionList } from "./SectionList";
import { FrameContext } from "./frame-context";
import styles from "./frame.module.css";

export function AdminFrame({ children }: { children: ReactNode }) {
  const [sessionEnded, setSessionEnded] = useState(false);
  const shownAddress = useRef(usePathname());
  const frame = useMemo(() => ({ sessionEnded, shownAddress }), [sessionEnded]);

  useEffect(() => whenSessionEnds(() => setSessionEnded(true)), []);

  return (
    <FrameContext.Provider value={frame}>
      <div data-admin className={styles.frame}>
        <a className={styles.skip} href="#main">
          Skip to the page
        </a>
        <aside aria-label="Staff admin" className={styles.side}>
          <Logo />
          <SectionList />
          <Account />
        </aside>
        <div className={styles.page}>{children}</div>
      </div>
    </FrameContext.Provider>
  );
}
