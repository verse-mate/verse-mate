import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { KEYS, type Row, TRY_AGAIN_SOON, readQueue } from "./moderationApi";
import { useCount } from "./useCount";

const idsOf = (rows: Row[]) => rows.map(({ id }) => id);

export function useWaiting() {
  const client = useQueryClient();
  const count = useCount();
  const { data, isError, refetch } = useQuery({
    queryKey: KEYS.queue,
    queryFn: readQueue,
    refetchOnWindowFocus: false,
    ...TRY_AGAIN_SOON,
  });
  const [shownIds, setShownIds] = useState<string[]>([]);

  const checkedAt = Math.max(count.dataUpdatedAt, count.errorUpdatedAt);
  const firstCheck = useRef(checkedAt);
  useEffect(() => {
    if (!checkedAt || checkedAt === firstCheck.current) return;
    if (firstCheck.current) refetch();
    firstCheck.current = checkedAt;
  }, [checkedAt, refetch]);

  const shown = data?.filter(({ id }) => shownIds.includes(id)) ?? [];
  if (data?.length && !shown.length) setShownIds(idsOf(data));
  const rows = shown.length ? shown : data;

  const showAll = (all = data ?? []) => setShownIds(idsOf(all));

  const refresh = async () => {
    const fresh = await client.fetchQuery({
      queryKey: KEYS.queue,
      queryFn: readQueue,
    });
    showAll(fresh);
    return fresh;
  };

  return {
    rows,
    arrived: data?.filter((row) => !rows?.includes(row)) ?? [],
    number: count.isError ? undefined : count.data?.waiting,
    isError,
    refetch,
    refresh,
    showAll,
  };
}

export type Waiting = ReturnType<typeof useWaiting>;
