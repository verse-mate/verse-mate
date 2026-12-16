export const narrowsRollout = (current: number, next: number): boolean =>
  next < current;

export const parseRollout = (value: string): number | null => {
  if (!/^\d{1,3}$/.test(value.trim())) return null;
  const rollout = Number(value);
  return rollout >= 0 && rollout <= 100 ? rollout : null;
};
