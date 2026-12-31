const HOUR_MS = 3_600_000;

export function hourlyLimit(
  total: number,
  reserved: number,
  now: () => number = Date.now,
) {
  let hour = 0;
  let ordinaryUsed = 0;
  let reservedUsed = 0;
  let leftOut = 0;

  return {
    admit(matters: boolean): "ordinary" | "reserved" | undefined {
      const current = Math.floor(now() / HOUR_MS);
      if (current !== hour) {
        hour = current;
        ordinaryUsed = 0;
        reservedUsed = 0;
      }
      if (ordinaryUsed < total - reserved) {
        ordinaryUsed += 1;
        return "ordinary";
      }
      if (matters && reservedUsed < reserved) {
        reservedUsed += 1;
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
