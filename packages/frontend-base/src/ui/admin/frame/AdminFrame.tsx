"use client";

import { usePathname } from "next/navigation";
import { type ReactNode, useMemo, useRef } from "react";
import { Account } from "./Account";
import { Logo } from "./Logo";
import { NotStaff } from "./NotStaff";
import { SectionList } from "./SectionList";
import { FrameContext } from "./frame-context";
import styles from "./frame.module.css";
import { useLostAccess } from "./useLostAccess";

export function AdminFrame({ children }: { children: ReactNode }) {
  const lost = useLostAccess();
  const shownAddress = useRef(usePathname());
  const frame = useMemo(
    () => ({ sessionEnded: lost === "session", shownAddress }),
    [lost],
  );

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
        <div className={styles.page}>
          {lost === "staff" ? <NotStaff /> : children}
        </div>
      </div>
    </FrameContext.Provider>
  );
}
