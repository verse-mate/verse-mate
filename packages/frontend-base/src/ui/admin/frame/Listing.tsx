import { type ReactNode, useEffect, useRef } from "react";
import { AdminButton } from "./AdminButton";
import { Message } from "./Outcome";
import { nothingHasFocus } from "./focus";
import styles from "./parts.module.css";
import { useTryAgain } from "./useTryAgain";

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
  old,
  onRetry,
}: { what: string; trying?: boolean; old?: boolean; onRetry: () => void }) {
  const failure = old
    ? `Could not load ${what} again, so this may be old.`
    : `Could not load ${what}.`;
  return (
    <div role="alert" className={styles.notLoaded}>
      <Message kind={trying ? "notice" : "error"}>
        <p>{trying ? `Loading ${what}.` : failure}</p>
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
  failed?: boolean;
  onRetry: () => Promise<unknown>;
  children: (items: T[]) => ReactNode;
}

export function Listing<T>({
  what,
  empty,
  items,
  failed,
  onRetry,
  children,
}: ListingProps<T>) {
  const list = useRef<HTMLDivElement>(null);
  const { trying, tried, tryAgain } = useTryAgain(onRetry);
  const missing = failed || trying;
  const arrived = items !== undefined && !missing;

  useEffect(() => {
    if (tried && arrived && nothingHasFocus())
      list.current?.focus({ preventScroll: true });
  }, [tried, arrived]);

  return (
    <>
      {missing ? (
        <NotLoaded
          what={what}
          trying={trying}
          old={items !== undefined}
          onRetry={tryAgain}
        />
      ) : null}
      {items ? (
        <div ref={list} tabIndex={-1} className={styles.list}>
          {items.length ? (
            children(items)
          ) : typeof empty === "string" ? (
            <p className={styles.note}>{empty}</p>
          ) : (
            empty
          )}
        </div>
      ) : missing ? null : (
        <LoadingRows what={what} />
      )}
    </>
  );
}
