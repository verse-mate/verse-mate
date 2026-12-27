import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { LoadingRows, NotLoaded } from "../frame/Listing";
import { useTryAgain } from "../frame/useTryAgain";
import { type Landing, Rows, type RowsProps } from "./Rows";
import styles from "./moderation.module.css";
import { KEYS, TRY_AGAIN_SOON, readDecided } from "./moderationApi";

const TYPING_MS = 250;

function useSettled(text: string) {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), TYPING_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return settled;
}

const found = (n: number, more: boolean) =>
  `${more ? `More than ${n}` : n} ${n === 1 ? "decision" : "decisions"} found`;

export interface DecidedListProps extends Omit<RowsProps, "label" | "rows"> {
  words: string;
  onWords: (words: string) => void;
  onLanding: (landing: Landing) => void;
}

export function DecidedList({
  words,
  onWords,
  onLanding,
  ...rows
}: DecidedListProps) {
  const field = useRef<HTMLInputElement>(null);
  const search = useSettled(words.trim());
  const decided = useInfiniteQuery({
    queryKey: [...KEYS.decided, search],
    queryFn: ({ pageParam }) => readDecided(search, pageParam),
    initialPageParam: "",
    getNextPageParam: ({ next }) => next,
    placeholderData: keepPreviousData,
    ...TRY_AGAIN_SOON,
  });
  const all = decided.data?.pages.flatMap(({ items }) => items);

  const { trying, tryAgain } = useTryAgain(async () => {
    const { isSuccess } = await decided.refetch();
    if (isSuccess) onLanding({ id: "", index: 0 });
  });

  const showOlder = async () => {
    const index = all?.length ?? 0;
    const { isSuccess } = await decided.fetchNextPage();
    if (isSuccess) onLanding({ id: "", index });
  };

  const total = () => {
    if (decided.isPlaceholderData) return "Searching";
    return search && all?.length
      ? found(all.length, decided.hasNextPage)
      : "Words are erased 90 days after the last decision.";
  };

  const results = () => {
    if (trying || (decided.isError && !all))
      return (
        <NotLoaded what="the decisions" trying={trying} onRetry={tryAgain} />
      );
    if (!all) return <LoadingRows what="the decisions" />;
    if (all.length) return <Rows label="Decided" rows={all} {...rows} />;
    return search ? (
      <div className={styles.none}>
        <p>Nobody by that name or email</p>
        <AdminButton
          kind="link"
          onClick={() => {
            onWords("");
            field.current?.focus();
          }}
        >
          Clear
        </AdminButton>
      </div>
    ) : (
      <p className={styles.none}>Nothing has been decided yet.</p>
    );
  };

  return (
    <>
      <label className={styles.search}>
        <Search size={20} strokeWidth={1.75} aria-hidden />
        <input
          ref={field}
          type="search"
          aria-label="Search by name or email"
          placeholder="Name or email"
          autoComplete="off"
          value={words}
          onChange={(event) => onWords(event.target.value)}
        />
      </label>
      <output className={styles.note}>{total()}</output>
      <div role="status">{all?.length ? null : results()}</div>
      {all?.length ? results() : null}
      <div role="alert">
        {decided.isFetchNextPageError ? (
          <p className={styles.error}>Could not load older decisions.</p>
        ) : null}
      </div>
      {decided.hasNextPage ? (
        <AdminButton
          kind="link"
          className={styles.older}
          off={decided.isFetchingNextPage}
          onClick={showOlder}
        >
          Show Older Decisions
        </AdminButton>
      ) : null}
    </>
  );
}
