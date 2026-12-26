export const PLACES = {
  waiting: { name: "Waiting", address: "/admin/moderation" },
  decided: { name: "Decided", address: "/admin/moderation/decided" },
  restricted: {
    name: "Restricted People",
    address: "/admin/moderation/restricted",
  },
} as const;

export type Place = keyof typeof PLACES;

const HOME = PLACES.waiting.address;

export const addressOfItem = (id: string) => `${HOME}/${id}`;

export const isModeration = (address: string | null) =>
  address === HOME || Boolean(address?.startsWith(`${HOME}/`));

export function opened(address: string): { place?: Place; itemId?: string } {
  const place = (Object.keys(PLACES) as Place[]).find(
    (candidate) => PLACES[candidate].address === address,
  );
  return place ? { place } : { itemId: address.slice(HOME.length + 1) };
}
