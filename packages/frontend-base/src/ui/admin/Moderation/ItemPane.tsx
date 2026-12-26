import { useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { LoadingRows } from "../frame/Listing";
import { useTryAgain } from "../frame/useTryAgain";
import { BigMessage } from "./BigMessage";
import { ItemView, type ItemViewProps } from "./ItemView";
import { type Item, KEYS, TRY_AGAIN_SOON, readItem } from "./moderationApi";
import { useAfterEachCount, useCount } from "./useCount";

export function useItem(id?: string) {
  const count = useCount();
  const query = useQuery({
    queryKey: KEYS.item(id ?? ""),
    queryFn: () => readItem(id ?? ""),
    enabled: id !== undefined,
    refetchOnWindowFocus: false,
    ...TRY_AGAIN_SOON,
  });
  const { refetch } = query;
  useAfterEachCount(
    count,
    useCallback(() => {
      if (id) refetch();
    }, [id, refetch]),
  );
  return query;
}

export interface ItemPaneProps extends Omit<ItemViewProps, "item"> {
  item: Item | null | undefined;
  failed: boolean;
  onRetry: () => Promise<unknown>;
  onBack: () => void;
}

export function ItemPane({
  item,
  failed,
  onRetry,
  onBack,
  ...view
}: ItemPaneProps) {
  const [shown, setShown] = useState(false);
  const { trying, tried, tryAgain } = useTryAgain(onRetry);
  const arriving = view.arriving || tried;

  if (item) {
    if (!shown) setShown(true);
    return <ItemView item={item} {...view} arriving={arriving} />;
  }
  return (
    <div role="status">
      {item === null ? (
        <BigMessage
          key="gone"
          icon="failed"
          title="This item no longer exists"
          landing={arriving || shown}
        >
          <p>The person has deleted their account, or the address is wrong.</p>
          <AdminButton onClick={onBack}>Back to the Queue</AdminButton>
        </BigMessage>
      ) : failed || trying ? (
        <BigMessage
          key="failed"
          icon="failed"
          title={trying ? "Loading this item" : "Couldn’t load this item"}
          landing={view.arriving}
        >
          <AdminButton off={trying} onClick={tryAgain}>
            Try Again
          </AdminButton>
        </BigMessage>
      ) : (
        <LoadingRows what="the item" />
      )}
    </div>
  );
}
