import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { product } from "../product";

export type Kind = "refused" | "help" | "reported_comment" | "reported_person";

export type Verdict =
  | "keep-refused"
  | "publish"
  | "wrote"
  | "nobody-wrote"
  | "remove"
  | "keep"
  | "hide"
  | "no-action";

export type Decision = {
  what: Verdict;
  by: string;
  at: string;
  stopped?: boolean;
  answered?: boolean;
};

export type Person = {
  name: string;
  email: string;
  since: string;
  stopped?: { by: string; at: string };
  hidden?: { by: string; at: string };
};

export type Report = { reason: string; note?: string; at: string };

export type Item = {
  id: string;
  kind: Kind;
  urgent: boolean;
  covered?: boolean;
  opened_at: string;
  sent_at?: string;
  person?: Person;
  body: string | null;
  rule?: string;
  about?: "name" | "picture" | "behaviour";
  deleted_at?: string;
  rewritten_at?: string;
  hidden_by_check?: boolean;
  erased_at?: string;
  reports?: Report[];
  before?: { name: string; body: string }[];
  earlier: { what: string; by: string; at: string }[];
  decisions: Decision[];
  taken?: Decision;
};

export type Restricted = {
  stopped: { person: Person; by: string; at: string; reason: string }[];
  hidden: { person: Person; by: string; at: string }[];
};

export type User = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  is_admin: boolean;
  createdAt: string;
};

export type Pin = {
  user_id: string;
  email: string;
  enabled: boolean;
  created_by_email: string;
  created_at: string;
};

export type FeatureFlag = {
  key: string;
  description: string;
  enabled: boolean;
  rollout: number;
  pinned_on: number;
  pinned_off: number;
  updated_by_email: string;
  updated_at: string;
};

export const NOW = new Date("2027-01-07T09:40:00Z");
export const ME = "Sam Ortiz";

const url = (path: string) =>
  `${product.apiBase(window.location.origin)}${path}`;

const read = async <T>(path: string): Promise<T> => {
  const response = await fetch(url(path));
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
};

export const send = async (path: string, body: unknown) => {
  const response = await fetch(url(path), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
};

const useRead = <T>(path: string, enabled = true) =>
  useQuery({
    enabled,
    queryKey: ["noticket-94-design", window.location.pathname, path],
    queryFn: () => read<T>(path),
    retry: false,
    retryOnMount: false,
    staleTime: Number.POSITIVE_INFINITY,
  });

type Session = {
  decided: Record<string, Decision[]>;
  last?: { item: Item; decision: Decision };
  allowed: string[];
  toast?: string;
  landing?: number;
  moved: boolean;
};

let session: Session = { decided: {}, allowed: [], moved: false };
const listeners = new Set<() => void>();

const change = (next: Partial<Session>) => {
  session = { ...session, ...next };
  for (const notify of listeners) notify();
};

export const useSession = () =>
  useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => session,
  );

const TOAST_MS = 5000;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

export const say = (toast: string) => {
  clearTimeout(toastTimer);
  change({ toast });
  toastTimer = setTimeout(() => change({ toast: undefined }), TOAST_MS);
};

export const record = (item: Item, decision: Decision) =>
  change({
    decided: {
      ...session.decided,
      [item.id]: [decision, ...(session.decided[item.id] ?? [])],
    },
    last: { item, decision },
  });

export const allow = (name: string) =>
  change({ allowed: [...session.allowed, name] });

export const move = () => change({ moved: true });
export const moved = () => session.moved;

export const land = (row?: number) => change({ landing: row });
export const landing = () => session.landing;

export const useWaiting = () => {
  const { decided } = useSession();
  const query = useRead<{
    items: Item[];
    last?: { item: Item; decision: Decision };
  }>("/admin/moderation/items");
  const here = query.data?.items.filter(({ id }) => !decided[id]);
  return { ...query, here, items: here?.filter(({ taken }) => !taken) };
};

export const useDecided = (enabled: boolean) => {
  const { decided } = useSession();
  const query = useRead<{ items: Item[] }>(
    "/admin/moderation/decided",
    enabled,
  );
  const items = query.data?.items.map((item) => ({
    ...item,
    decisions: [...(decided[item.id] ?? []), ...item.decisions],
  }));
  return { ...query, items };
};

export const useRestricted = () => {
  const { allowed } = useSession();
  const query = useRead<Restricted>("/admin/moderation/people");
  const left = ({ person }: { person: Person }) =>
    !allowed.includes(person.name);
  return {
    ...query,
    stopped: query.data?.stopped.filter(left) ?? [],
    hidden: query.data?.hidden.filter(left) ?? [],
  };
};

export const useUsers = () => useRead<User[]>("/admin/users");
export const useFlags = () => useRead<FeatureFlag[]>("/admin/features");
export const usePins = (key: string) =>
  useRead<Pin[]>(`/admin/features/${key}/overrides`);
export const useRecipients = () =>
  useRead<{ count: number }>("/admin/notifications/recipient-count");

const PHONE = "(max-width: 760px)";

export const useIsPhone = () =>
  useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia(PHONE);
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    () => window.matchMedia(PHONE).matches,
  );

export const media = (file: string) =>
  `${import.meta.env.BASE_URL.replace(/\/$/, "")}/prototype-media/noticket-94-design/${file}`;
