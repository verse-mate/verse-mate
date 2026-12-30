"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { LoadingRows } from "../frame/Listing";
import { SectionMenu } from "../frame/SectionMenu";
import { SessionEnded } from "../frame/SessionEnded";
import { nothingHasFocus } from "../frame/focus";
import { useFrame } from "../frame/frame-context";
import frame from "../frame/frame.module.css";
import { useIsPhone } from "../frame/useIsPhone";
import { useTryAgain } from "../frame/useTryAgain";
import { BigMessage } from "./BigMessage";
import { DecidedList } from "./DecidedList";
import { ItemPane, useItem } from "./ItemPane";
import { RestrictedPeople } from "./RestrictedPeople";
import { type Landing, Rows } from "./Rows";
import {
  PLACES,
  type Place,
  addressOfItem,
  isModeration,
  opened,
} from "./addresses";
import { lastOne } from "./copy";
import styles from "./moderation.module.css";
import { type Item, KEYS, type Row, readDecided } from "./moderationApi";
import { type Waiting, useWaiting } from "./useWaiting";

const TOAST_MS = 5000;

function useToast() {
  const [toast, setToast] = useState<{ text: string; turn: number } | null>(
    null,
  );
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  const say = useCallback(
    (text: string) =>
      setToast((last) => ({ text, turn: (last?.turn ?? 0) + 1 })),
    [],
  );
  return [toast, say] as const;
}

function useArrival(pathname: string, itemId?: string) {
  const { shownAddress } = useFrame();
  const heading = useRef<HTMLHeadingElement>(null);
  const [loadedAt, setLoadedAt] = useState(() =>
    shownAddress.current === pathname ? pathname : null,
  );
  if (loadedAt && loadedAt !== pathname) setLoadedAt(null);

  useEffect(() => {
    const from = shownAddress.current;
    if (from === pathname) return;
    shownAddress.current = pathname;
    if (!itemId && !isModeration(from))
      heading.current?.focus({ preventScroll: true });
  }, [pathname, itemId, shownAddress]);

  return { heading, arriving: loadedAt !== pathname };
}

function Tabs({ place, number }: { place?: Place; number?: number }) {
  return (
    <nav className={styles.tabs} aria-label="Moderation">
      {(Object.keys(PLACES) as Place[]).map((key) => (
        <Link
          key={key}
          href={PLACES[key].address}
          prefetch={false}
          aria-current={key === place ? "page" : undefined}
        >
          {PLACES[key].name}
          {key === "waiting" && number ? <span>{number}</span> : null}
        </Link>
      ))}
    </nav>
  );
}

function LastDecision() {
  const { data } = useQuery({
    queryKey: KEYS.last,
    queryFn: () => readDecided("", ""),
  });
  const [last] = data?.items ?? [];
  const told = last && lastOne(last);
  return told ? <p>{told}</p> : null;
}

const nextAfter = (id: string, before: Row[], now: Row[]) => {
  const left = now.filter((row) => row.id !== id);
  const after = before
    .slice(before.findIndex((row) => row.id === id) + 1)
    .find((row) => left.some((other) => other.id === row.id));
  return left.find(({ urgent }) => urgent) ?? after ?? left[0];
};

function usePlace(pathname: string, item: Item | null | undefined) {
  const { place: addressed, itemId } = opened(pathname);
  const [from, setFrom] = useState(addressed);
  const [listOf, setListOf] = useState<{ id: string; place: Place }>();

  if (addressed && addressed !== from) setFrom(addressed);
  if (!itemId && listOf) setListOf(undefined);
  if (itemId && item && listOf?.id !== itemId)
    setListOf({
      id: itemId,
      place: item.decisions.length ? "decided" : "waiting",
    });

  if (addressed) return addressed;
  if (listOf?.id === itemId) return listOf?.place;
  return from === "restricted" ? undefined : from;
}

function useLanding(place?: Place, itemId?: string, rows?: Row[]) {
  const [landing, setLanding] = useState<Landing | null>(null);
  const lastOpen = useRef<(Landing & { place?: Place }) | null>(null);

  useEffect(() => {
    const last = lastOpen.current;
    if (itemId) {
      const index = rows?.findIndex(({ id }) => id === itemId) ?? -1;
      const known = last?.id === itemId ? last.index : 0;
      lastOpen.current = {
        id: itemId,
        index: index < 0 ? known : index,
        place,
      };
      return;
    }
    lastOpen.current = null;
    if (last && last.place === place && nothingHasFocus()) setLanding(last);
  }, [itemId, place, rows]);

  const onLanded = useCallback(() => setLanding(null), []);
  return { landing, setLanding, onLanded };
}

function Arrived({
  waiting,
  onLanding,
  onRetry,
}: {
  waiting: Waiting;
  onLanding: (landing: Landing) => void;
  onRetry: () => void;
}) {
  const { arrived, isError, showAll } = waiting;
  const show = () => {
    onLanding({ id: arrived[0].id, index: 0 });
    showAll();
  };
  return (
    <div role="status" className={styles.arrived}>
      {isError ? (
        <>
          <span>Couldn’t check for new items</span>
          <AdminButton kind="link" onClick={onRetry}>
            Try Again
          </AdminButton>
        </>
      ) : arrived.length ? (
        <>
          <span>{arrived.length} new</span>
          <AdminButton kind="link" onClick={show}>
            Show
          </AdminButton>
        </>
      ) : null}
    </div>
  );
}

export function Moderation() {
  const pathname = usePathname() ?? PLACES.waiting.address;
  const router = useRouter();
  const client = useQueryClient();
  const phone = useIsPhone();
  const { itemId } = opened(pathname);
  const [words, setWords] = useState("");
  const [toast, say] = useToast();
  const { heading, arriving } = useArrival(pathname, itemId);
  const waiting = useWaiting();
  const item = useItem(itemId);
  const { rows, number } = waiting;

  const itemFailed = item.isError || item.data === null;
  const place =
    usePlace(pathname, item.data) ?? (itemFailed ? "waiting" : undefined);
  const { landing, setLanding, onLanded } = useLanding(place, itemId, rows);
  const queue = useTryAgain(async () => {
    const { isSuccess } = await waiting.refetch();
    if (isSuccess) setLanding({ id: "", index: 0 });
  });

  const onDecided = async (decided: Item, done: string) => {
    for (const queryKey of [
      KEYS.count,
      KEYS.decided,
      KEYS.last,
      KEYS.restricted,
    ])
      client.invalidateQueries({ queryKey });
    say(done);
    if (decided.decisions.length > 1) return "staying";
    const before = rows ?? [];
    const now = await waiting.refresh().catch(() => before);
    const next = phone ? undefined : nextAfter(decided.id, before, now);
    router.push(next ? addressOfItem(next.id) : PLACES.waiting.address);
    return "leaving";
  };

  const nothingWaits = place === "waiting" && rows?.length === 0;
  const notLoaded = place === "waiting" && !rows && waiting.isError;
  const cannotTell = nothingWaits && waiting.isError;
  const trying = place === "waiting" && !rows?.length && queue.trying;

  const message =
    notLoaded || cannotTell || trying ? (
      <BigMessage
        icon="failed"
        title={trying ? "Loading the queue" : "Couldn’t load the queue"}
      >
        <p>Something urgent may be waiting.</p>
        <AdminButton off={trying} onClick={queue.tryAgain}>
          Try Again
        </AdminButton>
      </BigMessage>
    ) : nothingWaits ? (
      <BigMessage
        icon="done"
        title="Nothing is waiting"
        landing={landing !== null}
        onLanded={onLanded}
      >
        <LastDecision />
      </BigMessage>
    ) : null;

  const list = () => {
    if (place === "decided")
      return (
        <DecidedList
          words={words}
          onWords={setWords}
          openId={itemId}
          onOpen={({ id }) => router.push(addressOfItem(id))}
          landing={landing}
          onLanding={setLanding}
          onLanded={onLanded}
        />
      );
    if (message) return null;
    if (!place || !rows) return <LoadingRows what="the queue" />;
    return (
      <>
        <Arrived
          waiting={waiting}
          onLanding={setLanding}
          onRetry={queue.tryAgain}
        />
        <Rows
          label="Waiting"
          rows={rows}
          openId={itemId}
          onOpen={({ id }) => router.push(addressOfItem(id))}
          landing={landing}
          onLanded={onLanded}
        />
      </>
    );
  };

  const backTo = PLACES[place === "decided" ? "decided" : "waiting"].address;
  const onlyItem = phone && itemId !== undefined;
  const split = !phone && place !== "restricted" && (!message || itemId);
  const phoneTitle =
    place === "decided" ? "Decided" : number ? `${number} waiting` : null;

  return (
    <div className="ph-no-capture">
      {phone ? (
        <div className={frame.bar}>
          {onlyItem ? (
            <Link
              className={frame.iconButton}
              href={backTo}
              prefetch={false}
              aria-label={
                place === "decided" ? "Back to Decided" : "Back to the queue"
              }
            >
              <ArrowLeft size={24} strokeWidth={1.75} aria-hidden />
            </Link>
          ) : (
            <SectionMenu />
          )}
          <h1
            ref={heading}
            tabIndex={-1}
            aria-label={
              onlyItem && phoneTitle ? `Moderation, ${phoneTitle}` : undefined
            }
          >
            {(onlyItem && phoneTitle) || "Moderation"}
          </h1>
        </div>
      ) : null}
      <main
        id="main"
        tabIndex={-1}
        className={split ? styles.split : styles.whole}
      >
        <SessionEnded />
        {onlyItem ? null : (
          <section
            className={styles.list}
            aria-label={place && PLACES[place].name}
          >
            {phone ? null : (
              <h1 ref={heading} tabIndex={-1}>
                Moderation
              </h1>
            )}
            <Tabs place={place} number={number} />
            <div role="status" className={styles.message}>
              {message}
            </div>
            {place === "restricted" ? <RestrictedPeople say={say} /> : list()}
          </section>
        )}
        {split || onlyItem ? (
          <section className={styles.pane} aria-label="Item">
            {itemId ? (
              <ItemPane
                key={itemId}
                item={item.data}
                failed={item.isError}
                onRetry={item.refetch}
                onBack={() => router.push(PLACES.waiting.address)}
                arriving={arriving}
                toast={toast?.text}
                say={say}
                onDecided={onDecided}
              />
            ) : (
              <p className={styles.choose}>Choose an item to read it</p>
            )}
          </section>
        ) : null}
      </main>
      <output
        aria-live="polite"
        className={styles.toastPlace}
        data-behind={itemId ? "" : undefined}
      >
        {toast ? (
          <span key={toast.turn} className={styles.toast}>
            {toast.text}
          </span>
        ) : null}
      </output>
    </div>
  );
}
