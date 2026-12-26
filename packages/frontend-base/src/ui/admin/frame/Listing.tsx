import type { ReactNode } from "react";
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
  onRetry,
}: { what: string; onRetry: () => void }) {
  return (
    <div role="alert">
      <Message kind="error">
        <p>Could not load {what}.</p>
        <AdminButton onClick={onRetry}>Try Again</AdminButton>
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
  if (failed) return <NotLoaded what={what} onRetry={onRetry} />;
  if (loading || !items) return <LoadingRows what={what} />;
  if (!items.length)
    return typeof empty === "string" ? (
      <p className={styles.note}>{empty}</p>
    ) : (
      <>{empty}</>
    );
  return <>{children(items)}</>;
}
