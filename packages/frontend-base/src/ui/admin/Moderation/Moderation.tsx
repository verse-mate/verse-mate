"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type MutableRefObject, useEffect, useRef, useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { LoadingRows } from "../frame/Listing";
import { SectionMenu } from "../frame/SectionMenu";
import { SessionEnded } from "../frame/SessionEnded";
import { useFrame } from "../frame/frame-context";
import frame from "../frame/frame.module.css";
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
import { useIsPhone } from "./useIsPhone";
import { type Waiting, useWaiting } from "./useWaiting";

const TOAST_MS = 5000;

function useToast() {
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  return [toast, setToast] as const;
}

function useArrival(pathname: string, itemId?: string) {
  const { shownAddress } = useFrame();
  const heading = useRef<HTMLHeadingElement>(null);
  const loadedAt = useRef(shownAddress.current === pathname ? pathname : null);
  if (loadedAt.current !== pathname) loadedAt.current = null;

  useEffect(() => {
    const from = shownAddress.current;
    if (from === pathname) return;
    shownAddress.current = pathname;
    if (!itemId && !isModeration(from))
      heading.current?.focus({ preventScroll: true });
  }, [pathname, itemId, shownAddress]);

  return { heading, arriving: loadedAt.current === null };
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

function Arrived({
  waiting,
  landing,
}: { waiting: Waiting; landing: MutableRefObject<Landing | null> }) {
  const { arrived, isError, showAll, refetch } = waiting;
  const show = () => {
    landing.current = { id: arrived[0].id, index: 0 };
    showAll();
  };
  return (
    <div role="status" className={styles.arrived}>
      {isError ? (
        <>
          <span>Couldn’t check for new items</span>
          <AdminButton kind="link" onClick={() => refetch()}>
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
  const { place: addressed, itemId } = opened(pathname);
  const [from, setFrom] = useState<Place | null>(addressed ?? null);
  const [words, setWords] = useState("");
  const [toast, say] = useToast();
  const landing = useRef<Landing | null>(null);
  const { heading, arriving } = useArrival(pathname, itemId);
  const waiting = useWaiting();
  const item = useItem(itemId);
  const { rows, number } = waiting;

  if (addressed && addressed !== from) setFrom(addressed);
  if (!addressed && !from && item.data !== undefined)
    setFrom(item.data?.decisions.length ? "decided" : "waiting");
  const place = addressed ?? from ?? undefined;

  const lastOpen = useRef<Landing | null>(null);
  if (itemId) {
    const index = rows?.findIndex(({ id }) => id === itemId) ?? -1;
    if (lastOpen.current?.id !== itemId || index >= 0)
      lastOpen.current = { id: itemId, index: Math.max(0, index) };
  } else if (lastOpen.current) {
    landing.current = lastOpen.current;
    lastOpen.current = null;
  }

  const onDecided = async (decided: Item, done: string) => {
    for (const queryKey of [
      KEYS.count,
      KEYS.decided,
      KEYS.last,
      KEYS.restricted,
    ])
      client.invalidateQueries({ queryKey });
    say(done);
    if (place !== "waiting") return "staying";
    const before = rows ?? [];
    const now = await waiting.refresh().catch(() => before);
    const next = phone ? undefined : nextAfter(decided.id, before, now);
    router.push(next ? addressOfItem(next.id) : PLACES.waiting.address);
    return "leaving";
  };

  const nothingWaits = place === "waiting" && rows?.length === 0;
  const notLoaded = place === "waiting" && !rows && waiting.isError;
  const cannotTell = nothingWaits && waiting.isError;

  const message =
    notLoaded || cannotTell ? (
      <BigMessage icon="failed" title="Couldn’t load the queue">
        <p>Something urgent may be waiting.</p>
        <AdminButton onClick={() => waiting.refetch()}>Try Again</AdminButton>
      </BigMessage>
    ) : nothingWaits ? (
      <BigMessage
        icon="done"
        title="Nothing is waiting"
        landing={itemId ? undefined : landing}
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
        />
      );
    if (message) return null;
    if (!place || !rows) return <LoadingRows what="the queue" />;
    return (
      <>
        <Arrived waiting={waiting} landing={landing} />
        <Rows
          label="Waiting"
          rows={rows}
          openId={itemId}
          onOpen={({ id }) => router.push(addressOfItem(id))}
          landing={landing}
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
                toast={toast}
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
        {toast ? <span className={styles.toast}>{toast}</span> : null}
      </output>
    </div>
  );
}
