"use client";

import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { FollowedOutcome, useOutcome } from "../frame/Outcome";
import { PageAction } from "../frame/PageAction";
import { SectionPage } from "../frame/SectionPage";
import { nameOf } from "../frame/sections";
import { BatchList } from "./BatchList";
import { NewBatch } from "./NewBatch";
import { BATCHES_KEY } from "./batchesAdminApi";

export const BatchOperations = () => {
  const { attempt, ...told } = useOutcome();
  const queryClient = useQueryClient();
  const loading = useIsFetching({ queryKey: BATCHES_KEY }) > 0;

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
