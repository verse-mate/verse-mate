import { type ReactNode, useEffect, useRef, useState } from "react";
import { AdminButton } from "./AdminButton";
import { Message } from "./Outcome";
import styles from "./parts.module.css";

const ROWS = ["first", "second", "third", "fourth", "fifth"];

export function LoadingRows({ what }: { what: string }) {
  return (
    <output className={styles.loading}>
      <span className={styles.hidden}>Loading {what}</span>
      {ROWS.map((row) => (
        <span key={row} className={styles.loadingRow} aria-hidden />
      ))}
    </output>
  );
}

export function NotLoaded({
  what,
  trying,
  onRetry,
}: { what: string; trying?: boolean; onRetry: () => void }) {
  return (
    <div role="alert">
      <Message kind={trying ? "notice" : "error"}>
        <p>{`${trying ? "Loading" : "Could not load"} ${what}.`}</p>
        <AdminButton off={trying} onClick={onRetry}>
          Try Again
        </AdminButton>
      </Message>
    </div>
  );
}

export interface ListingProps<T> {
  what: string;
  empty: ReactNode;
  items: T[] | undefined;
  loading?: boolean;
  failed?: boolean;
  onRetry: () => void;
  children: (items: T[]) => ReactNode;
}

export function Listing<T>({
  what,
  empty,
  items,
  loading,
  failed,
  onRetry,
  children,
}: ListingProps<T>) {
  const list = useRef<HTMLDivElement>(null);
  const [asked, setAsked] = useState(false);
  const arrived = !failed && !loading && items !== undefined;

  useEffect(() => {
    if (!asked || !arrived) return;
    setAsked(false);
    if (document.activeElement === document.body) list.current?.focus();
  }, [asked, arrived]);

  const askAgain = () => {
    setAsked(true);
    onRetry();
  };

  if (failed || (asked && !arrived))
    return <NotLoaded what={what} trying={!failed} onRetry={askAgain} />;
  if (loading || !items) return <LoadingRows what={what} />;
  return (
    <div ref={list} tabIndex={-1}>
      {items.length ? (
        children(items)
      ) : typeof empty === "string" ? (
        <p className={styles.note}>{empty}</p>
      ) : (
        empty
      )}
    </div>
  );
}
