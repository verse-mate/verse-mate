const HOUR_MS = 3_600_000;

export function hourlyLimit<Kind extends string>(
  ordinary: number,
  reserved: Record<Kind, number>,
  now: () => number = Date.now,
) {
  let hour = 0;
  let ordinaryUsed = 0;
  let reservedUsed: Partial<Record<Kind, number>> = {};
  let leftOut = 0;

  return {
    admit(kind?: Kind): "ordinary" | "reserved" | undefined {
      const current = Math.floor(now() / HOUR_MS);
      if (current !== hour) {
        hour = current;
        ordinaryUsed = 0;
        reservedUsed = {};
      }
      if (ordinaryUsed < ordinary) {
        ordinaryUsed += 1;
        return "ordinary";
      }
      const used = kind ? reservedUsed[kind] ?? 0 : 0;
      if (kind && used < reserved[kind]) {
        reservedUsed[kind] = used + 1;
        return "reserved";
      }
      leftOut += 1;
      return undefined;
    },
    takeLeftOut() {
      const count = leftOut;
      leftOut = 0;
      return count;
    },
  };
}
