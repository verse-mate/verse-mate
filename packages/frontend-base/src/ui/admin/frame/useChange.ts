import { type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { Attempt } from "./Outcome";

export function useChange<Known>(
  attempt: Attempt,
  queryKey: QueryKey,
  { andWhatFollows = false } = {},
) {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);

  const change = async (
    action: Parameters<Attempt>[0],
    sentences: Parameters<Attempt>[1],
    after?: (known: Known) => Known,
  ) => {
    setSaving(true);
    const saved = await attempt(action, sentences);
    if (saved && after)
      queryClient.setQueryData<Known>(queryKey, (known) =>
        known === undefined ? known : after(known),
      );
    queryClient.invalidateQueries({ queryKey, exact: !andWhatFollows });
    setSaving(false);
    return saved;
  };

  return { saving, change };
}
