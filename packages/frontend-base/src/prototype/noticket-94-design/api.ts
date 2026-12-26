import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { product } from "../product";

export type Kind = "refused" | "help" | "reported_comment" | "reported_person";

export type Decision = { what: string; by: string; at: string; note?: string };

export type Person = {
  name: string;
  email: string;
  since: string;
  picture?: string;
};

export type Report = { reason: string; note?: string; at: string };

export type Item = {
  id: string;
  kind: Kind;
  urgent: boolean;
  covered?: boolean;
  opened_at: string;
  sent_at?: string;
  person: Person;
  body: string | null;
  rule?: string;
  about?: "name" | "picture" | "behaviour";
  deleted_at?: string;
  rewritten_at?: string;
  hidden_by_check?: boolean;
  reports?: Report[];
  before?: { name: string; body: string }[];
  earlier: Decision[];
  decisions: Decision[];
};

export type Restricted = {
  stopped: { person: Person; by: string; at: string; reason: string }[];
  hidden: { person: Person; by: string; at: string }[];
};

export const NOW = new Date("2027-01-07T09:40:00Z");

const read = async <T>(path: string): Promise<T> => {
  const response = await fetch(
    `${product.apiBase(window.location.origin)}${path}`,
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
};

const useRead = <T>(path: string) =>
  useQuery({
    queryKey: ["noticket-94-design", window.location.pathname, path],
    queryFn: () => read<T>(path),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });

export const useWaiting = () =>
  useRead<{ items: Item[]; last?: Decision }>("/admin/moderation/items");
export const useDecided = () =>
  useRead<{ items: Item[] }>("/admin/moderation/decided");
export const useRestricted = () =>
  useRead<Restricted>("/admin/moderation/people");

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
