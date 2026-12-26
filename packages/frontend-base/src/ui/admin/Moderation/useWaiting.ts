import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useFrame } from "../frame/frame-context";
import { KEYS, type Row, TRY_AGAIN_SOON, readQueue } from "./moderationApi";
import { useAfterEachCount, useCount } from "./useCount";

const idsOf = (rows: Row[]) => rows.map(({ id }) => id);

export function useWaiting() {
  const client = useQueryClient();
  const { sessionEnded } = useFrame();
  const count = useCount();
  const { data, isError, refetch } = useQuery({
    queryKey: KEYS.queue,
    queryFn: readQueue,
    refetchOnWindowFocus: false,
    ...TRY_AGAIN_SOON,
  });
  const [shownIds, setShownIds] = useState<string[]>([]);

  useAfterEachCount(count, refetch);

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
    number: count.unknown ? undefined : count.data?.waiting,
    isError: isError || sessionEnded,
    refetch,
    refresh,
    showAll,
  };
}

export type Waiting = ReturnType<typeof useWaiting>;
