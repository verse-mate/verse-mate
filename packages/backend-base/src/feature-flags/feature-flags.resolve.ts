import { createHash } from "node:crypto";

export type FlagDefinition = {
  key: string;
  enabled: boolean;
  rollout: number;
};

export const bucketOf = (flagKey: string, userId: string): number =>
  createHash("sha1").update(`${flagKey}:${userId}`).digest().readUInt32BE(0) %
  100;

export const resolveFlag = (
  flag: FlagDefinition | undefined,
  pin: boolean | undefined,
  userId: string,
): boolean => {
  if (pin !== undefined) return pin;
  if (!flag) return false;
  if (flag.enabled) return true;
  return bucketOf(flag.key, userId) < flag.rollout;
};
