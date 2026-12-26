import { useQuery } from "@tanstack/react-query";
import { useFrame } from "../frame/frame-context";
import { KEYS, readCount } from "./moderationApi";

const EVERY_MINUTE = 60_000;

export function useCount() {
  const { sessionEnded } = useFrame();
  return useQuery({
    queryKey: KEYS.count,
    queryFn: readCount,
    refetchInterval: EVERY_MINUTE,
    enabled: !sessionEnded,
  });
}
