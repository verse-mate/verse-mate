import { TriangleAlert } from "lucide-react";
import { type FocusEvent, type KeyboardEvent, useEffect, useRef } from "react";
import { nothingHasFocus } from "../frame/focus";
import { KIND, because, byFirstName, did, shortDay, since } from "./copy";
import styles from "./moderation.module.css";
import type { Row } from "./moderationApi";

export interface Landing {
  id: string;
  index: number;
}

export function Urgent() {
  return (
    <span className={styles.urgent}>
      <TriangleAlert size={14} strokeWidth={2} aria-hidden />
      Urgent
    </span>
  );
}

function RowButton({
  row,
  open,
  onOpen,
}: { row: Row; open: boolean; onOpen: () => void }) {
  const { kind, urgent, name, last } = row;
  return (
    <button
      type="button"
      className={styles.row}
      aria-current={open ? "true" : undefined}
      onClick={onOpen}
    >
      <span className={styles.line}>
        {urgent && !last ? <Urgent /> : null}
        <span className={styles.kind}>{KIND[kind]}</span>
        <span className={styles.wait}>
          {last ? shortDay(last.at) : since(row.opened_at)}
        </span>
      </span>
      {name ? <span className={styles.who}>{name}</span> : null}
      <span className={styles.because}>
        {last ? `${did(last)}, by ${byFirstName(last.by)}` : because(row)}
        {row.erased_at ? ". Words erased" : ""}
      </span>
    </button>
  );
}

const STEP: Record<string, number> = { ArrowDown: 1, ArrowUp: -1 };

const buttonsIn = (list: HTMLElement | null) => [
  ...(list?.querySelectorAll("button") ?? []),
];

const focusRow = (list: HTMLElement | null, index: number) => {
  const rows = buttonsIn(list);
  rows[Math.min(rows.length - 1, Math.max(0, index))]?.focus();
};

export interface RowsProps {
  label: string;
  rows: Row[];
  openId?: string;
  onOpen: (row: Row, index: number) => void;
  landing: Landing | null;
  onLanded: () => void;
}

export function Rows({
  label,
  rows,
  openId,
  onOpen,
  landing,
  onLanded,
}: RowsProps) {
  const list = useRef<HTMLUListElement>(null);
  const focused = useRef<number | null>(null);

  useEffect(() => {
    if (landing) {
      const at = rows.findIndex(({ id }) => id === landing.id);
      focusRow(list.current, at < 0 ? landing.index : at);
      onLanded();
    } else if (focused.current !== null && nothingHasFocus()) {
      focusRow(list.current, focused.current);
    }
  });

  const step = (event: KeyboardEvent<HTMLUListElement>) => {
    const by = STEP[event.key];
    if (!by) return;
    event.preventDefault();
    const at = buttonsIn(list.current).indexOf(
      event.target as HTMLButtonElement,
    );
    focusRow(list.current, at + by);
  };

  const remember = ({ target }: FocusEvent<HTMLUListElement>) => {
    focused.current = buttonsIn(list.current).indexOf(
      target as unknown as HTMLButtonElement,
    );
  };

  return (
    <ul
      ref={list}
      className={styles.rows}
      aria-label={label}
      onKeyDown={step}
      onFocus={remember}
      onBlur={() => {
        focused.current = null;
      }}
    >
      {rows.map((row, index) => (
        <li key={row.id}>
          <RowButton
            row={row}
            open={row.id === openId}
            onOpen={() => onOpen(row, index)}
          />
        </li>
      ))}
    </ul>
  );
}
