"use client";

import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useEffect } from "react";
import { FollowedOutcome, nothingSaid, useOutcome } from "../frame/Outcome";
import { PageAction } from "../frame/PageAction";
import { SectionPage } from "../frame/SectionPage";
import { nameOf } from "../frame/sections";
import { BatchList } from "./BatchList";
import { NewBatch, creatingNow } from "./NewBatch";
import { BATCHES_KEY } from "./batchesAdminApi";

const lastSaid = nothingSaid();

const forgetUnlessCreating = () => () => {
  if (!creatingNow.get()) lastSaid.set({});
};

export const BatchOperations = () => {
  const { attempt, ...told } = useOutcome(lastSaid);
  const queryClient = useQueryClient();
  const loading = useIsFetching({ queryKey: BATCHES_KEY }) > 0;

  useEffect(forgetUnlessCreating, []);

  return (
    <SectionPage
      title={nameOf("batches")}
      action={
        <PageAction
          label="Refresh"
          Icon={RefreshCw}
          off={loading}
          onClick={() =>
            queryClient.invalidateQueries({ queryKey: BATCHES_KEY })
          }
        />
      }
    >
      <FollowedOutcome {...told} />
      <NewBatch attempt={attempt} />
      <BatchList attempt={attempt} />
    </SectionPage>
  );
};
