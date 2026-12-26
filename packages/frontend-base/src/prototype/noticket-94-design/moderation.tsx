import { ArrowLeft, CircleCheck, CloudOff, Search } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type Decision,
  type Item,
  type Verdict,
  land,
  landing,
  record,
  useDecided,
  useIsPhone,
  useSession,
  useWaiting,
} from "./api";
import type { Asked } from "./confirm";
import { lastOne } from "./copy";
import { ItemView, Row } from "./item";
import { Frame, go, to } from "./nav";

type Place = "Waiting" | "Decided" | "Restricted People";

const STATE_OF: Record<string, string> = {
  dana: "item/help",
  kevin: "item/covered",
  ana: "item/worried",
  bruno: "item/refused",
  marcus: "item/reported",
  teo: "item/person",
  priya: "item/mistake",
  rewritten: "item/rewritten",
  hidden: "item/hidden-by-check",
  again: "item/again",
  deleted: "item/deleted",
  owen: "item/decided",
  erased: "item/erased",
};

export function Tabs({ current }: { current: Place }) {
  const { items } = useWaiting();
  const tabs: [Place, string][] = [
    ["Waiting", "moderation/queue"],
    ["Decided", "moderation/decided"],
    ["Restricted People", "people/restricted"],
  ];
  return (
    <nav className="adm-tabs" aria-label="Moderation">
      {tabs.map(([name, state]) => (
        <a
          key={name}
          href={to(state)}
          aria-current={name === current ? "page" : undefined}
        >
          {name}
          {name === "Waiting" && items?.length ? (
            <span className="number">{items.length}</span>
          ) : null}
        </a>
      ))}
    </nav>
  );
}

const stepThrough = (event: KeyboardEvent<HTMLUListElement>) => {
  const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (!by) return;
  const rows = [...event.currentTarget.querySelectorAll("button")];
  const at = rows.indexOf(document.activeElement as HTMLButtonElement);
  event.preventDefault();
  rows[Math.min(rows.length - 1, Math.max(0, at + by))]?.focus();
};

function List({
  label,
  items,
  open,
  onOpen,
}: {
  label: string;
  items: Item[];
  open?: string;
  onOpen: (item: Item) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const row = landing();
    if (row === undefined) return;
    const rows = list.current?.querySelectorAll("button") ?? [];
    rows[Math.min(row, rows.length - 1)]?.focus();
    land();
  }, []);
  return (
    <ul
      ref={list}
      className="adm-queue"
      aria-label={label}
      onKeyDown={stepThrough}
    >
      {items.map((item) => (
        <Row
          key={item.id}
          item={item}
          current={item.id === open}
          onOpen={() => onOpen(item)}
        />
      ))}
    </ul>
  );
}

const matching = (items: Item[], words: string) =>
  words.trim()
    ? items.filter(({ person }) =>
        `${person?.name} ${person?.email}`
          .toLowerCase()
          .includes(words.trim().toLowerCase()),
      )
    : items;

function DecidedList({
  items,
  open,
  onOpen,
}: { items: Item[]; open?: string; onOpen: (item: Item) => void }) {
  const [words, setWords] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const found = matching(items, words);
  return (
    <>
      <label className="adm-search">
        <Search size={20} strokeWidth={1.75} aria-hidden />
        <input
          ref={field}
          type="search"
          aria-label="Search by name or email"
          placeholder="Name or email"
          value={words}
          onChange={(event) => setWords(event.target.value)}
        />
      </label>
      <output className="adm-label note">
        {words.trim() && found.length
          ? `${found.length} ${found.length === 1 ? "decision" : "decisions"} found`
          : "Words are erased 90 days after the last decision."}
      </output>
      {found.length ? (
        <List label="Decided" items={found} open={open} onOpen={onOpen} />
      ) : (
        <div className="adm-none" role="status">
          <p>Nobody by that name or email</p>
          <button
            type="button"
            className="adm-link"
            onClick={() => {
              setWords("");
              field.current?.focus();
            }}
          >
            Clear
          </button>
        </div>
      )}
    </>
  );
}

export function Message({
  icon,
  title,
  children,
}: { icon: "done" | "failed"; title: string; children?: ReactNode }) {
  const Icon = icon === "done" ? CircleCheck : CloudOff;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (landing() === undefined) return;
    heading.current?.focus();
    land();
  }, []);
  return (
    <div className="adm-message">
      <Icon size={40} strokeWidth={1.5} aria-hidden />
      <h2 ref={heading} tabIndex={-1}>
        {title}
      </h2>
      {children}
    </div>
  );
}

export function ModerationPage({
  place,
  children,
}: { place: Place; children: ReactNode }) {
  const phone = useIsPhone();
  return (
    <Frame section="Moderation">
      <main id="main" className={phone ? "adm-phone-page" : "adm-page"}>
        {phone ? null : <h1>Moderation</h1>}
        <Tabs current={place} />
        {children}
      </main>
    </Frame>
  );
}

const BackTo = ({ place }: { place: Place }) => (
  <a
    className="adm-icon"
    href={to(place === "Decided" ? "moderation/decided" : "moderation/queue")}
    aria-label={place === "Decided" ? "Back to Decided" : "Back to the queue"}
  >
    <ArrowLeft size={24} strokeWidth={1.75} aria-hidden />
  </a>
);

export type ModerationProps = {
  place?: "Waiting" | "Decided";
  open?: string;
  again?: Decision;
  asked?: Asked;
  steps?: Partial<Record<Verdict, string>>;
};

export function Moderation({
  place = "Waiting",
  open,
  again,
  asked,
  steps = {},
}: ModerationProps) {
  const phone = useIsPhone();
  const waiting = useWaiting();
  const decided = useDecided(place === "Decided");
  const session = useSession();
  const [chosen, setChosen] = useState<string>();
  const query = place === "Waiting" ? waiting : decided;
  if (query.isError)
    return (
      <ModerationPage place={place}>
        <Message icon="failed" title="Couldn’t load the queue">
          <p>Something urgent may be waiting.</p>
          <button
            type="button"
            className="adm-button"
            onClick={() => query.refetch()}
          >
            Try Again
          </button>
        </Message>
      </ModerationPage>
    );
  if (!query.items) return <Frame section="Moderation">{null}</Frame>;
  const { items } = query;
  const id = chosen ?? open;
  const all = place === "Waiting" ? waiting.here ?? items : items;
  const found = all.find((one) => one.id === id);
  const taken = found?.taken;
  const item = found && taken ? { ...found, decisions: [taken] } : found;
  const last = session.last ?? waiting.data?.last;

  if (place === "Waiting" && !items.length)
    return (
      <ModerationPage place="Waiting">
        <Message icon="done" title="Nothing is waiting">
          {last ? <p>{lastOne(last.item, last.decision)}</p> : null}
        </Message>
      </ModerationPage>
    );

  const rowOf = (one: Item) => items.findIndex(({ id }) => id === one.id);
  const openItem = (one: Item) => {
    if (phone) land(rowOf(one));
    const state = STATE_OF[one.id];
    if (state) go(state);
    else setChosen(one.id);
  };
  const onDone = (one: Item, decision: Decision) => {
    const row = rowOf(one);
    const next =
      items.find(({ id, urgent }) => urgent && id !== one.id) ?? items[row + 1];
    record(one, decision);
    if (place === "Decided") return;
    if (!phone && next && STATE_OF[next.id]) return go(STATE_OF[next.id]);
    land(row);
    go("moderation/queue");
  };
  const view = item ? (
    <ItemView
      key={item.id}
      item={item}
      again={again}
      taken={Boolean(taken)}
      asked={asked}
      steps={Object.fromEntries(
        Object.entries(steps).map(([verdict, state]) => [
          verdict,
          () => go(state),
        ]),
      )}
      onDone={onDone}
    />
  ) : null;
  const list =
    place === "Waiting" ? (
      <List label="Waiting" items={items} open={item?.id} onOpen={openItem} />
    ) : (
      <DecidedList items={items} open={item?.id} onOpen={openItem} />
    );

  if (phone && view)
    return (
      <Frame
        section="Moderation"
        title={place === "Waiting" ? `${items.length} waiting` : "Decided"}
        back={<BackTo place={place} />}
      >
        <main id="main" className="adm-phone-item">
          {view}
        </main>
      </Frame>
    );
  if (phone) return <ModerationPage place={place}>{list}</ModerationPage>;
  return (
    <Frame section="Moderation">
      <main id="main" className="adm-split">
        <section className="list" aria-label={place}>
          <h1>Moderation</h1>
          <Tabs current={place} />
          {list}
        </section>
        <section className="pane" aria-label="Item">
          {view ?? <p className="adm-choose">Choose an item to read it</p>}
        </section>
      </main>
    </Frame>
  );
}
