import {
  AudioLines,
  Bell,
  BookOpen,
  Flag,
  FlaskConical,
  Highlighter,
  Layers,
  type LucideIcon,
  Menu,
  MessageSquareText,
  RefreshCw,
  ShieldAlert,
  Sun,
  Tags,
  TriangleAlert,
  Users,
} from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { ME, media, move, useIsPhone, useSession, useWaiting } from "./api";
import "./admin.css";

export type Section =
  | "Moderation"
  | "Users"
  | "Explanations"
  | "Topics"
  | "Daily Verses"
  | "Auto-Highlights"
  | "Audio"
  | "Prompts"
  | "Playground"
  | "Batches"
  | "Regeneration"
  | "Notifications"
  | "Feature Flags";

const GROUPS: [string, [Section, LucideIcon, string?][]][] = [
  [
    "Readers",
    [
      ["Moderation", ShieldAlert, "moderation/queue"],
      ["Users", Users, "users/list"],
    ],
  ],
  [
    "Content",
    [
      ["Explanations", BookOpen],
      ["Topics", Tags],
      ["Daily Verses", Sun],
      ["Auto-Highlights", Highlighter],
      ["Audio", AudioLines],
    ],
  ],
  [
    "AI",
    [
      ["Prompts", MessageSquareText],
      ["Playground", FlaskConical],
      ["Batches", Layers],
      ["Regeneration", RefreshCw],
    ],
  ],
  [
    "App",
    [
      ["Notifications", Bell, "notifications/compose"],
      ["Feature Flags", Flag, "flags/list"],
    ],
  ],
];

const HOME = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/noticket-94-design/`;

export const to = (state: string) => `${HOME}${state}`;

export const go = (state: string) => {
  move();
  history.pushState(null, "", to(state));
};

export const stay = (event: { preventDefault: () => void }) =>
  event.preventDefault();

const followInPlace = (event: MouseEvent) => {
  const link = (event.target as Element).closest?.("a");
  const path = link?.getAttribute("href") ?? "";
  if (event.defaultPrevented || event.metaKey || !path.startsWith(HOME)) return;
  event.preventDefault();
  go(path.slice(HOME.length));
};

export function Logo() {
  return <img className="adm-logo" src={media("logo.png")} alt="VerseMate" />;
}

export function Sections({ current }: { current: Section }) {
  const { items } = useWaiting();
  const open = items?.length ?? 0;
  const urgent = items?.filter((item) => item.urgent).length ?? 0;
  return (
    <nav className="adm-sections" aria-label="Admin sections">
      {GROUPS.map(([group, sections]) => (
        <div key={group} className="group">
          <p className="name">{group}</p>
          <ul>
            {sections.map(([section, Icon, state]) => (
              <li key={section}>
                <a
                  href={state ? to(state) : "#"}
                  onClick={state ? undefined : stay}
                  aria-current={section === current ? "page" : undefined}
                  aria-label={
                    section === "Moderation" && open > 0
                      ? `Moderation, ${open} waiting${urgent ? `, ${urgent} urgent` : ""}`
                      : undefined
                  }
                >
                  <Icon size={20} strokeWidth={1.75} aria-hidden />
                  <span className="grow">{section}</span>
                  {section === "Moderation" && open > 0 ? (
                    <span className="count">
                      {urgent ? (
                        <TriangleAlert size={16} strokeWidth={2} aria-hidden />
                      ) : null}
                      {open}
                    </span>
                  ) : null}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function Account() {
  return (
    <div className="adm-account">
      <span className="adm-face" aria-hidden>
        {ME[0]}
      </span>
      <span className="grow">
        {ME}
        <a href="https://app.versemate.org" onClick={stay}>
          Back to VerseMate
        </a>
      </span>
    </div>
  );
}

function PhoneBar({
  section,
  title,
  back,
  action,
}: {
  section: Section;
  title: string;
  back?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="adm-phonebar">
      {back ?? (
        <a
          className="adm-icon"
          href={to("frame/menu")}
          aria-label="Admin sections"
        >
          <Menu size={24} strokeWidth={1.75} aria-hidden />
        </a>
      )}
      <h1
        className="grow"
        aria-label={title === section ? undefined : `${section}, ${title}`}
      >
        {title}
      </h1>
      {action}
    </header>
  );
}

function Toast() {
  const { toast } = useSession();
  return (
    <output className="adm-toast-place">
      {toast ? <span className="adm-toast">{toast}</span> : null}
    </output>
  );
}

export function Frame({
  section,
  title = section,
  back,
  action,
  children,
}: {
  section: Section;
  title?: string;
  back?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const phone = useIsPhone();
  useEffect(() => {
    document.addEventListener("click", followInPlace);
    return () => document.removeEventListener("click", followInPlace);
  }, []);
  return (
    <div className="adm">
      <a className="adm-skip" href="#main">
        Skip to the page
      </a>
      {phone ? (
        <>
          <PhoneBar
            section={section}
            title={title}
            back={back}
            action={action}
          />
          {children}
        </>
      ) : (
        <div className="adm-columns">
          <div className="adm-side">
            <Logo />
            <Sections current={section} />
            <Account />
          </div>
          {children}
        </div>
      )}
      <Toast />
    </div>
  );
}
