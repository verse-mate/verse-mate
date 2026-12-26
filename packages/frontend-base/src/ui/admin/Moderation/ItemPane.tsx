import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { AdminButton } from "../frame/AdminButton";
import { LoadingRows } from "../frame/Listing";
import { BigMessage } from "./BigMessage";
import { ItemView, type ItemViewProps } from "./ItemView";
import { type Item, KEYS, TRY_AGAIN_SOON, readItem } from "./moderationApi";
import { useCount } from "./useCount";

export function useItem(id?: string) {
  const { dataUpdatedAt: checkedAt } = useCount();
  const query = useQuery({
    queryKey: KEYS.item(id ?? ""),
    queryFn: () => readItem(id ?? ""),
    enabled: id !== undefined,
    refetchOnWindowFocus: false,
    ...TRY_AGAIN_SOON,
  });
  const { refetch } = query;
  const lastCheck = useRef(checkedAt);
  useEffect(() => {
    if (checkedAt === lastCheck.current) return;
    if (lastCheck.current && id) refetch();
    lastCheck.current = checkedAt;
  }, [checkedAt, id, refetch]);
  return query;
}

export interface ItemPaneProps extends Omit<ItemViewProps, "item"> {
  item: Item | null | undefined;
  failed: boolean;
  onRetry: () => void;
  onBack: () => void;
}

export function ItemPane({
  item,
  failed,
  onRetry,
  onBack,
  ...view
}: ItemPaneProps) {
  const arrived = useRef(view.arriving);
  if (item) {
    arrived.current = true;
    return <ItemView item={item} {...view} />;
  }
  return (
    <div role="status">
      {item === null ? (
        <BigMessage
          icon="failed"
          title="This item no longer exists"
          landing={arrived}
        >
          <p>The person has deleted their account, or the address is wrong.</p>
          <AdminButton onClick={onBack}>Back to the Queue</AdminButton>
        </BigMessage>
      ) : failed ? (
        <BigMessage
          icon="failed"
          title="Couldn’t load this item"
          landing={arrived}
        >
          <AdminButton onClick={onRetry}>Try Again</AdminButton>
        </BigMessage>
      ) : (
        <LoadingRows what="the item" />
      )}
    </div>
  );
}
