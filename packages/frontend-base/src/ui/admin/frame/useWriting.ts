import { useEffect, useRef, useState } from "react";

export function useWriting<T>(start: T) {
  const [written, write] = useState(start);
  const shown = useRef<T | null>(null);

  useEffect(() => {
    shown.current = written;
    return () => {
      shown.current = null;
    };
  }, [written]);

  const stillShows = (sent: T) => shown.current === sent;

  return { written, write, stillShows };
}
