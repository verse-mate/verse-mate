import { ArrowLeft, ChevronLeft, ChevronRight, Menu, X } from "lucide-react";
import { useState } from "react";
import { type Item, useIsPhone, useWaiting } from "./api";
import { KIND, because, first, since } from "./copy";
import { ItemView, Page, Row, Tabs, Urgent } from "./item";
import { Account, Logo, PlaceMenu, Sections, SideColumn, stay } from "./nav";

const noun = (n: number) => `${n} waiting`;

function PhoneHeader({
  title,
  onBack,
}: { title: string; onBack?: () => void }) {
  return (
    <header className="adm-phonebar">
      {onBack ? (
        <button
          type="button"
          className="adm-icon"
          aria-label="Back to the queue"
          onClick={onBack}
        >
          <ArrowLeft size={24} strokeWidth={1.75} aria-hidden />
        </button>
      ) : (
        <button type="button" className="adm-icon" aria-label="Admin sections">
          <Menu size={24} strokeWidth={1.75} aria-hidden />
        </button>
      )}
      <p className="grow">{title}</p>
    </header>
  );
}

function Queue({
  items,
  open,
  onOpen,
}: { items: Item[]; open?: string; onOpen: (id: string) => void }) {
  return (
    <ul className="adm-queue" aria-label="Waiting">
      {items.map((item) => (
        <Row
          key={item.id}
          item={item}
          current={item.id === open}
          onOpen={() => onOpen(item.id)}
        />
      ))}
    </ul>
  );
}

export function SideBySide() {
  const phone = useIsPhone();
  const { data } = useWaiting();
  const [open, setOpen] = useState<string | null>(null);
  if (!data) return <Page>{null}</Page>;
  const { items } = data;
  const id = open ?? (phone ? null : items[0].id);
  const item = items.find((one) => one.id === id);
  if (phone)
    return (
      <Page>
        <PhoneHeader
          title={item ? noun(items.length) : "Moderation"}
          onBack={item ? () => setOpen(null) : undefined}
        />
        {item ? (
          <main className="adm-phone-item">
            <ItemView item={item} />
          </main>
        ) : (
          <main className="adm-phone-page">
            <h1 className="adm-hidden">Moderation</h1>
            <Tabs current="Waiting" waiting={items.length} />
            <Queue items={items} onOpen={setOpen} />
          </main>
        )}
      </Page>
    );
  return (
    <Page>
      <div className="adm-columns">
        <SideColumn current="Moderation" />
        <main className="adm-split">
          <section className="list" aria-label="Queue">
            <h1>Moderation</h1>
            <Tabs current="Waiting" waiting={items.length} />
            <Queue items={items} open={id ?? undefined} onOpen={setOpen} />
          </section>
          <section className="one" aria-label="Item">
            {item ? <ItemView key={item.id} item={item} /> : null}
          </section>
        </main>
      </div>
    </Page>
  );
}

const STRIP = 4;

export function OneAtATime() {
  const phone = useIsPhone();
  const { data } = useWaiting();
  const [at, setAt] = useState<number | null>(null);
  if (!data) return <Page>{null}</Page>;
  const { items } = data;
  const index = at ?? (phone ? -1 : 0);
  const item = items[index];
  const from = Math.max(0, Math.min(index, items.length - STRIP));
  const step = (by: number) =>
    setAt(Math.min(items.length - 1, Math.max(0, index + by)));
  const progress = item ? (
    <div className="adm-progress">
      <button
        type="button"
        className="adm-icon"
        aria-label="Previous"
        disabled={index === 0}
        onClick={() => step(-1)}
      >
        <ChevronLeft size={24} strokeWidth={1.75} aria-hidden />
      </button>
      <p>{`${index + 1} of ${items.length} waiting`}</p>
      <button
        type="button"
        className="adm-icon"
        aria-label="Next"
        disabled={index === items.length - 1}
        onClick={() => step(1)}
      >
        <ChevronRight size={24} strokeWidth={1.75} aria-hidden />
      </button>
    </div>
  ) : null;
  const start = (
    <div className="adm-start">
      <p className="adm-heading">{`${items.length} waiting, ${items.filter(({ urgent }) => urgent).length} of them urgent`}</p>
      <button
        type="button"
        className="adm-button main"
        onClick={() => setAt(0)}
      >
        Start With the First
      </button>
      <Queue
        items={items}
        onOpen={(id) => setAt(items.findIndex((one) => one.id === id))}
      />
    </div>
  );
  if (phone)
    return (
      <Page>
        <PhoneHeader
          title="Moderation"
          onBack={item ? () => setAt(-1) : undefined}
        />
        {item ? (
          <main className="adm-phone-item">
            {progress}
            <ItemView key={item.id} item={item} />
          </main>
        ) : (
          <main className="adm-phone-page">
            <h1 className="adm-hidden">Moderation</h1>
            <Tabs current="Waiting" waiting={items.length} />
            {start}
          </main>
        )}
      </Page>
    );
  return (
    <Page>
      <div className="adm-columns">
        <SideColumn current="Moderation" />
        <main className="adm-focus">
          <div className="top">
            <h1>Moderation</h1>
            <Tabs current="Waiting" waiting={items.length} />
          </div>
          {item ? (
            <>
              <div className="strip">
                {progress}
                <ol aria-label="Next in the queue">
                  {items.slice(from, from + STRIP).map((one, n) => (
                    <li key={one.id}>
                      <button
                        type="button"
                        aria-current={one.id === item.id ? "true" : undefined}
                        onClick={() => setAt(from + n)}
                      >
                        {one.urgent ? (
                          <Urgent />
                        ) : (
                          <span className="wait">{since(one.opened_at)}</span>
                        )}
                        <span className="who">{first(one.person.name)}</span>
                        <span className="kind">{because(one)}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
              <ItemView key={item.id} item={item} />
            </>
          ) : (
            start
          )}
        </main>
      </div>
    </Page>
  );
}

export function FullWidth() {
  const phone = useIsPhone();
  const { data } = useWaiting();
  const [open, setOpen] = useState<string | null | undefined>(undefined);
  const [menu, setMenu] = useState(false);
  if (!data) return <Page>{null}</Page>;
  const { items } = data;
  const id = open === undefined ? (phone ? null : items[0].id) : open;
  const item = items.find((one) => one.id === id);
  if (phone)
    return (
      <Page>
        <PhoneHeader
          title={item ? noun(items.length) : "Moderation"}
          onBack={item ? () => setOpen(null) : undefined}
        />
        {item ? (
          <main className="adm-phone-item">
            <ItemView item={item} />
          </main>
        ) : (
          <main className="adm-phone-page">
            <h1 className="adm-hidden">Moderation</h1>
            <Tabs current="Waiting" waiting={items.length} />
            <Queue items={items} onOpen={setOpen} />
          </main>
        )}
      </Page>
    );
  return (
    <Page>
      <header className="adm-topbar">
        <Logo />
        <PlaceMenu
          current="Moderation"
          open={menu}
          onToggle={() => setMenu(!menu)}
        />
        <Account />
      </header>
      {menu ? (
        <div className="adm-megamenu">
          <Sections current="Moderation" />
        </div>
      ) : null}
      <main className="adm-wide">
        <h1>Moderation</h1>
        <Tabs current="Waiting" waiting={items.length} />
        <table className="adm-table">
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col">Person</th>
              <th scope="col">Why</th>
              <th scope="col">Waiting</th>
            </tr>
          </thead>
          <tbody>
            {items.map((one) => (
              <tr key={one.id}>
                <td>
                  <button
                    type="button"
                    className="adm-link ink"
                    onClick={() => setOpen(one.id)}
                  >
                    {KIND[one.kind]}
                  </button>
                  {one.urgent ? <Urgent /> : null}
                </td>
                <td>{one.person.name}</td>
                <td className="because">{because(one)}</td>
                <td className="number">{since(one.opened_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </main>
      {item ? (
        <div className="adm-over">
          <section
            className="adm-panel"
            role="dialog"
            aria-modal="true"
            aria-label={KIND[item.kind]}
          >
            <div className="bar">
              <p>{KIND[item.kind]}</p>
              <button
                type="button"
                className="close"
                aria-label="Close"
                onClick={() => setOpen(null)}
              >
                <X size={20} strokeWidth={1.75} aria-hidden />
              </button>
            </div>
            <ItemView key={item.id} item={item} />
          </section>
        </div>
      ) : null}
    </Page>
  );
}

export { stay };
