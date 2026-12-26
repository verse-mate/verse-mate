import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useFrame } from "../frame/frame-context";
import { type Count, KEYS, readCount } from "./moderationApi";

const EVERY_MINUTE = 60_000;

export function useCount() {
  const { sessionEnded } = useFrame();
  const count = useQuery({
    queryKey: KEYS.count,
    queryFn: readCount,
    refetchInterval: EVERY_MINUTE,
    enabled: !sessionEnded,
  });
  return { ...count, unknown: count.isError || sessionEnded };
}

export function useAfterEachCount(
  count: Pick<UseQueryResult<Count>, "dataUpdatedAt" | "errorUpdatedAt">,
  readAgain: () => void,
) {
  const at = Math.max(count.dataUpdatedAt, count.errorUpdatedAt);
  const last = useRef(at);
  useEffect(() => {
    if (!at || at === last.current) return;
    if (last.current) readAgain();
    last.current = at;
  }, [at, readAgain]);
}
