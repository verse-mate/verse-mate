export const parseRollout = (value: string): number | null => {
  if (!/^\d{1,3}$/.test(value.trim())) return null;
  const rollout = Number(value);
  return rollout >= 0 && rollout <= 100 ? rollout : null;
};

export type RolloutAction =
  | { type: "refuse" }
  | { type: "save"; rollout: number }
  | { type: "confirm"; rollout: number };

export const rolloutAction = (
  current: number,
  input: string,
): RolloutAction => {
  const rollout = parseRollout(input);
  if (rollout === null) return { type: "refuse" };
  return { type: rollout < current ? "confirm" : "save", rollout };
};
