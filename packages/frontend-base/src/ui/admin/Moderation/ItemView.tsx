import { useQueryClient } from "@tanstack/react-query";
import { EyeOff } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { dayOf, when } from "../frame/dates";
import { Confirm } from "./Confirm";
import { Quote } from "./Quote";
import { Urgent } from "./Rows";
import { WriteTo } from "./WriteTo";
import {
  type Choice,
  KIND,
  byFirstName,
  choices,
  decidedBy,
  did,
  didEarlier,
  first,
  needsLooking,
  people,
  reasons,
  sentence,
  since,
  title,
  whatChanged,
  whatIsKept,
  why,
  worried,
} from "./copy";
import styles from "./moderation.module.css";
import { type Item, KEYS, type Outcome } from "./moderationApi";

function useFocusAfterRender() {
  const page = useRef<HTMLElement>(null);
  const next = useRef<string | null>(null);

  useEffect(() => {
    if (!next.current) return;
    page.current?.querySelector<HTMLElement>(next.current)?.focus();
    next.current = null;
  });

  const focusAfterRender = (selector: string) => {
    next.current = selector;
  };
  return { page, focusAfterRender };
}

function useTabName(name: string) {
  useEffect(() => {
    const before = document.title;
    const mine = `${name} · Moderation · VerseMate Admin`;
    document.title = mine;
    return () => {
      if (document.title === mine) document.title = before;
    };
  }, [name]);
}

function Heading({ item, waiting }: { item: Item; waiting: boolean }) {
  const id = useId();
  return (
    <header className={styles.heading}>
      <p id={id} className={styles.meta}>
        {item.urgent && waiting ? <Urgent /> : null}
        {item.decisions.length ? null : (
          <span>Waiting {since(item.opened_at)}</span>
        )}
        {item.sent_at ? <span>Sent {when(item.sent_at)}</span> : null}
      </p>
      <h2 id={`item-${item.id}`} aria-describedby={id} tabIndex={-1}>
        {title(item)}
      </h2>
    </header>
  );
}

const NEAR = 2;

function Before({ comments }: { comments: Item["before"] }) {
  const [all, setAll] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const folded = all ? 0 : Math.max(0, comments.length - NEAR);

  useEffect(() => {
    if (all) list.current?.querySelector("li")?.focus();
  }, [all]);

  if (!comments.length) return null;
  return (
    <div className={styles.before}>
      {folded ? (
        <AdminButton kind="link" onClick={() => setAll(true)}>
          Show {folded} earlier {folded === 1 ? "comment" : "comments"}
        </AdminButton>
      ) : null}
      <ol ref={list} aria-label="The comments before it">
        {comments.slice(folded).map(({ name, body }, index) => (
          <li key={`${folded + index}`} tabIndex={-1}>
            <b>{first(name)}</b> {body}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Covered({ item, onShow }: { item: Item; onShow: () => void }) {
  const picture = item.kind === "reported_person";
  return (
    <div className={styles.covered}>
      <EyeOff size={24} strokeWidth={1.75} aria-hidden />
      <p>
        {picture
          ? "The picture is covered, because someone reported it as offensive."
          : "The words are covered: sexual content involving a minor."}
      </p>
      <AdminButton onClick={onShow}>
        {picture ? "Show the Picture" : "Show the Comment"}
      </AdminButton>
    </div>
  );
}

function Picture({ item }: { item: Item }) {
  const [failed, setFailed] = useState(false);
  const name = first(item.person?.name);
  const picture = item.person?.picture;
  const described = `${name}’s picture`;
  if (!picture || failed)
    return (
      <p data-shown tabIndex={-1}>
        {picture
          ? "The picture could not be loaded."
          : `${name} has no picture now.`}
      </p>
    );
  return (
    <img
      data-shown
      tabIndex={-1}
      className={styles.picture}
      src={picture}
      alt={described}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

function What({
  item,
  looked,
  onShow,
}: { item: Item; looked: boolean; onShow: () => void }) {
  if (item.erased_at) return null;
  if (item.covered && !looked) return <Covered item={item} onShow={onShow} />;
  if (item.kind === "reported_person")
    return item.covered ? <Picture item={item} /> : null;
  return (
    <>
      <Before comments={item.before} />
      <div data-shown tabIndex={-1}>
        <Quote language={item.language}>{item.body}</Quote>
      </div>
    </>
  );
}

function Why({ item }: { item: Item }) {
  const all = reasons(item);
  const kept = whatIsKept(item);
  return (
    <div className={styles.why}>
      {all.length > 1 ? <p>Reported by {people(item.reporters)}</p> : null}
      {all.map(({ reason, reports }) => (
        <div key={reason}>
          <p>
            {all.length > 1
              ? reason
              : `Reported by ${people(reports.length)}: ${reason}`}
          </p>
          {reports.map(({ note, at }) => (
            <p key={at} className={styles.note}>
              {sentence(when(at))}
              {note ? `: “${note}”` : null}
            </p>
          ))}
        </div>
      ))}
      {why(item).map((line) => (
        <p key={line}>{line}</p>
      ))}
      {kept ? (
        <p className={item.erased_at ? undefined : styles.note}>{kept}</p>
      ) : null}
    </div>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Facts({ item }: { item: Item }) {
  const { person, earlier } = item;
  if (!person) return null;
  const before = earlier.filter(({ this_comment }) => this_comment);
  const others = earlier.filter(({ this_comment }) => !this_comment);
  const lines = (some: Item["earlier"]) =>
    some.map((made) => (
      <span key={`${made.at}${made.what}`} className={styles.one}>
        {didEarlier(made)}
      </span>
    ));
  return (
    <dl className={styles.facts}>
      {before.length ? (
        <Fact name="Decided before">{lines(before)}</Fact>
      ) : null}
      <Fact name="Who">
        <span className={styles.one}>{person.name}</span>
        <span>{person.email}</span>
        {person.stopped ? (
          <span className={styles.one}>
            Can’t comment since {dayOf(person.stopped.at)}, stopped by{" "}
            {byFirstName(person.stopped.by)}
          </span>
        ) : null}
        {person.hidden ? (
          <span className={styles.one}>
            Other readers already see “VerseMate reader” since{" "}
            {dayOf(person.hidden.at)}, hidden by {byFirstName(person.hidden.by)}
          </span>
        ) : null}
        {person.id ? null : (
          <span className={styles.one}>Has deleted the account</span>
        )}
      </Fact>
      {person.since ? (
        <Fact name="Reader since">{dayOf(person.since)}</Fact>
      ) : null}
      <Fact name="Earlier decisions">
        {others.length ? lines(others) : "None"}
      </Fact>
    </dl>
  );
}

function Decisions({ item }: { item: Item }) {
  return (
    <ol className={styles.decisions} aria-label="Decisions">
      {item.decisions.map((decision) => (
        <li key={decision.at}>
          {did(decision)}
          <span>{decidedBy(decision)}</span>
        </li>
      ))}
    </ol>
  );
}

function Choices({
  item,
  looked,
  onChoose,
}: { item: Item; looked: boolean; onChoose: (choice: Choice) => void }) {
  const id = useId();
  const all = choices(item);
  const held = looked
    ? undefined
    : all.find((choice) => needsLooking(item, choice));
  const what = item.kind === "reported_person" ? "picture" : "comment";
  return (
    <>
      <div className={styles.buttons}>
        {all.map((choice) => (
          <AdminButton
            key={choice.id}
            data-choice
            off={choice === held}
            aria-describedby={choice === held ? id : undefined}
            onClick={() => onChoose(choice)}
          >
            {choice.label}
          </AdminButton>
        ))}
      </div>
      {held ? (
        <p id={id} className={styles.note}>
          Show the {what} before choosing {held.label}.
        </p>
      ) : null}
    </>
  );
}

export interface ItemViewProps {
  item: Item;
  arriving: boolean;
  toast?: string;
  say: (toast: string) => void;
  onDecided: (item: Item, done: string) => Promise<"leaving" | "staying">;
}

export function ItemView({
  item,
  arriving,
  toast,
  say,
  onDecided,
}: ItemViewProps) {
  const [seen, setSeen] = useState(item);
  const [looked, setLooked] = useState(false);
  const [asking, setAsking] = useState<Choice | null>(null);
  const [again, setAgain] = useState(false);
  const [news, setNews] = useState<{ before: Item; stops: boolean } | null>(
    null,
  );
  const mine = useRef<string | null>(null);
  const client = useQueryClient();
  const { page, focusAfterRender } = useFocusAfterRender();
  useTabName(KIND[item.kind]);

  if (item.state !== seen.state) {
    if (item.state !== mine.current) {
      setNews({ before: seen, stops: asking !== null });
      setAsking(null);
      if (asking) focusAfterRender("[data-news]");
    }
    if (item.decisions[0]?.at !== seen.decisions[0]?.at) setAgain(false);
    setSeen(item);
  }

  useEffect(() => {
    if (arriving) page.current?.querySelector("h2")?.focus();
  }, [arriving, page]);

  const decided = item.decisions.length > 0;
  const choosing = !item.about_you && (!decided || again);

  const settle = async (answer: Outcome | null, done: string) => {
    if (answer?.applied) mine.current = answer.item.state;
    client.setQueryData(KEYS.item(item.id), answer?.item ?? null);
    if (!answer?.applied) {
      client.invalidateQueries({ queryKey: KEYS.count });
      return;
    }
    if ((await onDecided(answer.item, done)) === "leaving") return;
    setNews(null);
    setAsking(null);
    focusAfterRender("[data-again]");
  };

  const reopen = (open: boolean) => {
    setAgain(open);
    setNews(null);
    focusAfterRender(open ? "[data-choice]" : "[data-again]");
  };

  const told = news ? (
    <p data-news tabIndex={-1}>
      {whatChanged(news.before, item)}
    </p>
  ) : null;

  return (
    <article
      ref={page}
      className={styles.item}
      aria-labelledby={`item-${item.id}`}
    >
      <div className={styles.scroll}>
        <Heading item={item} waiting={!decided || again} />
        <What
          item={item}
          looked={looked}
          onShow={() => {
            setLooked(true);
            focusAfterRender("[data-shown]");
          }}
        />
        <Why item={item} />
        {choosing && (item.kind === "help" || worried(item)) ? (
          <WriteTo item={item} say={say} />
        ) : null}
        {item.erased_at ? <Decisions item={item} /> : null}
        <Facts item={item} />
      </div>
      {item.erased_at ? null : (
        <div className={styles.decide}>
          {toast ? (
            <span className={styles.toast} aria-hidden>
              {toast}
            </span>
          ) : null}
          <div role="alert">{news?.stops ? told : null}</div>
          <div role="status">{news?.stops ? null : told}</div>
          {decided && !news ? <Decisions item={item} /> : null}
          {item.about_you ? (
            <p className={styles.note}>
              This item is about you. Someone else on the team decides it.
            </p>
          ) : choosing ? (
            <Choices item={item} looked={looked} onChoose={setAsking} />
          ) : (
            <div className={styles.buttons}>
              <AdminButton data-again onClick={() => reopen(true)}>
                Decide Again
              </AdminButton>
            </div>
          )}
          {again ? (
            <AdminButton kind="link" onClick={() => reopen(false)}>
              Leave It as It Is
            </AdminButton>
          ) : null}
        </div>
      )}
      {asking ? (
        <Confirm
          item={item}
          choice={asking}
          onClose={() => setAsking(null)}
          onAnswer={settle}
        />
      ) : null}
    </article>
  );
}
