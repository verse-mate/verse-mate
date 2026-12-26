import {
  AudioLines,
  Bell,
  BookOpen,
  ChevronDown,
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
  Users,
} from "lucide-react";
import type { ReactNode } from "react";
import { media, useWaiting } from "./api";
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

export const to = (state: string) =>
  `${import.meta.env.BASE_URL.replace(/\/$/, "")}/noticket-94-design/${state}`;

export const stay = (event: { preventDefault: () => void }) =>
  event.preventDefault();

export function Logo() {
  return <img className="adm-logo" src={media("logo.png")} alt="VerseMate" />;
}

export function Sections({ current }: { current: Section }) {
  const { data } = useWaiting();
  const open = data?.items.length ?? 0;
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
                >
                  <Icon size={20} strokeWidth={1.75} aria-hidden />
                  <span className="grow">{section}</span>
                  {section === "Moderation" && open > 0 ? (
                    <span className="count">
                      {open}
                      <span className="adm-hidden"> waiting</span>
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
        S
      </span>
      <span className="grow">
        Sam Ortiz
        <a href="https://app.versemate.org" onClick={stay}>
          Back to VerseMate
        </a>
      </span>
    </div>
  );
}

export function SideColumn({ current }: { current: Section }) {
  return (
    <div className="adm-side">
      <Logo />
      <Sections current={current} />
      <Account />
    </div>
  );
}

export function PhoneBar({
  title,
  back,
}: {
  title: string;
  back?: ReactNode;
}) {
  const { data } = useWaiting();
  const open = data?.items.length ?? 0;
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
      <p className="grow">{title}</p>
      {title !== "Moderation" && !back && open > 0 ? (
        <a
          className="adm-icon"
          href={to("moderation/queue")}
          aria-label={`Moderation, ${open} waiting`}
        >
          <ShieldAlert size={24} strokeWidth={1.75} aria-hidden />
        </a>
      ) : null}
    </header>
  );
}

export function PlaceMenu({
  current,
  open,
  onToggle,
}: { current: Section; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className="adm-place"
      aria-expanded={open}
      onClick={onToggle}
    >
      {current}
      <ChevronDown size={20} strokeWidth={1.75} aria-hidden />
    </button>
  );
}
