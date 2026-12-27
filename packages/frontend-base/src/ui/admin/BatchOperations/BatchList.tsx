import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { Field } from "../frame/Field";
import { Listing, LoadingRows, NotLoaded } from "../frame/Listing";
import { type Attempt, refusedOr } from "../frame/Outcome";
import { Part } from "../frame/Part";
import { Question } from "../frame/Question";
import { WideTable } from "../frame/WideTable";
import { dayOf } from "../frame/dates";
import { nothingHasFocus } from "../frame/focus";
import parts from "../frame/parts.module.css";
import { useTryAgain } from "../frame/useTryAgain";
import styles from "./BatchOperations.module.css";
import {
  costOf,
  isOver,
  isParent,
  isRunning,
  labelOf,
  mayHaveTranslations,
  nameOf,
  requestsOf,
  wordsFor,
} from "./batches";
import {
  BATCHES_KEY,
  type Batch,
  type Now,
  PAGE,
  type Stopped,
  cancel,
  check,
  checkAll,
  getBatches,
  getInside,
  getNow,
  getSummary,
} from "./batchesAdminApi";

const COLUMNS = [
  "ID",
  "Book or Batch",
  "Type",
  "Status",
  "Cost",
  "Created",
  "Actions",
];

const Across = ({ children }: { children: ReactNode }) => (
  <tr>
    <td colSpan={COLUMNS.length}>
      <div className={styles.across}>{children}</div>
    </td>
  </tr>
);

const JUST_LOOKED = 30_000;

const nowKey = ({ openai_batch_id }: Batch, status: string) => [
  ...BATCHES_KEY,
  "now",
  openai_batch_id,
  status,
];

const isNow = ({ queryKey }: { queryKey: readonly unknown[] }) =>
  queryKey[BATCHES_KEY.length] === "now";

const ErrorFile = ({ label, batch }: { label: string; batch: Batch }) =>
  batch.error_file_content ? (
    <Field label={label} className={styles.errors}>
      <textarea readOnly value={batch.error_file_content} />
    </Field>
  ) : null;

const Details = ({ batch }: { batch: Batch }) => {
  const now = useQuery({
    queryKey: nowKey(batch, batch.status),
    queryFn: () => getNow(batch),
    placeholderData: keepPreviousData,
    staleTime: JUST_LOOKED,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  return (
    <Across>
      <Listing
        what={`the state of batch ${batch.id} at OpenAI`}
        empty={null}
        items={now.data ? [now.data] : undefined}
        failed={now.isError}
        onRetry={now.refetch}
      >
        {([found]) => (
          <dl className={parts.facts}>
            <dt>OpenAI batch</dt>
            <dd>{found.id}</dd>
            <dt>Status</dt>
            <dd>{labelOf(found.status)}</dd>
            <dt>Requests</dt>
            <dd>{requestsOf(found) ?? "Not counted yet"}</dd>
            {found.total ? (
              <>
                <dt>Progress</dt>
                <dd>{`${Math.round(found.progress * 100)}%`}</dd>
              </>
            ) : null}
          </dl>
        )}
      </Listing>
      <ErrorFile label="Error File Content" batch={batch} />
    </Across>
  );
};

interface ActionsProps {
  busy: boolean;
  onCheck: (batch: Batch) => void;
  onCancel: (batch: Batch) => void;
}

const Inside = ({ batch, ...actions }: ActionsProps & { batch: Batch }) => {
  const inside = useQuery({
    queryKey: [...BATCHES_KEY, "inside", batch.id],
    queryFn: () => getInside(batch),
  });
  const { trying, tryAgain } = useTryAgain(inside.refetch);
  const what = isParent(batch)
    ? `the batches inside ${batch.id}`
    : `the translations made after ${batch.id}`;

  if (inside.isError || trying)
    return (
      <Across>
        <NotLoaded what={what} trying={trying} onRetry={tryAgain} />
      </Across>
    );
  if (!inside.data)
    return (
      <Across>
        <LoadingRows what={what} />
      </Across>
    );
  if (inside.data.length === 0)
    return isParent(batch) ? (
      <Across>
        <p className={parts.note}>
          {isOver(batch)
            ? "Nothing inside this batch is known to have started."
            : "There is nothing inside this batch yet."}
        </p>
      </Across>
    ) : null;
  return (
    <>
      <Across>
        <p className={parts.note}>
          {isParent(batch)
            ? `Inside batch ${batch.id}: ${inside.data.length}`
            : `Translations made again after ${batch.id}`}
        </p>
      </Across>
      {inside.data.map((one) => (
        <Row key={one.id} inside batch={one} {...actions} />
      ))}
    </>
  );
};

interface RowProps extends ActionsProps {
  batch: Batch;
  inside?: boolean;
}

const Row = ({ batch, inside, ...actions }: RowProps) => {
  const [open, setOpen] = useState(false);
  const parent = isParent(batch);
  const summary = useQuery({
    queryKey: [...BATCHES_KEY, "summary", batch.id],
    queryFn: () => getSummary(batch),
    refetchOnWindowFocus: false,
    enabled: parent && batch.status !== "failed",
  });
  const { busy, onCheck, onCancel } = actions;
  const status = summary.data?.aggregate_status ?? batch.status;
  const running = isRunning(status);
  const buttons = useRef<HTMLDivElement>(null);
  const asked = useRef(false);
  const reachesOpenAi = parent || batch.openai_batch_id !== null;
  const which = `batch ${batch.id}, ${nameOf(batch)}`;

  useEffect(() => {
    if (running || !asked.current) return;
    asked.current = false;
    if (nothingHasFocus())
      buttons.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [running]);

  return (
    <>
      <tr data-inside={inside ? "" : undefined} className={styles.row}>
        <td className={parts.number}>{batch.id}</td>
        <td>{nameOf(batch)}</td>
        <td className={parts.number}>{batch.batch_type}</td>
        <td data-status={status} className={styles.status}>
          {summary.data?.status_progress_text ?? labelOf(status)}
          {summary.isError ? ". Could not count what is inside." : null}
        </td>
        <td className={parts.number}>
          {costOf(summary.data?.total_cost ?? batch.actual_cost)}
        </td>
        <td className={parts.number}>{dayOf(batch.created_at)}</td>
        <td>
          <div ref={buttons} className={parts.actions}>
            <AdminButton
              kind="link"
              off={busy || !reachesOpenAi}
              aria-label={`Monitor: ${which}`}
              onClick={() => onCheck(batch)}
            >
              Monitor
            </AdminButton>
            <AdminButton
              kind="link"
              off={!reachesOpenAi}
              aria-expanded={open}
              aria-label={`${open ? "Hide details" : "Details"}: ${which}`}
              onClick={() => setOpen(!open)}
            >
              {open ? "Hide" : "Details"}
            </AdminButton>
            {running ? (
              <AdminButton
                kind="link"
                off={busy}
                aria-label={`Cancel: ${which}`}
                onClick={() => {
                  asked.current = true;
                  onCancel(batch);
                }}
              >
                Cancel
              </AdminButton>
            ) : null}
          </div>
        </td>
      </tr>
      {open && !parent ? <Details batch={batch} /> : null}
      {open && parent && batch.error_file_content ? (
        <Across>
          <ErrorFile label="Parts Not Known to Have Started" batch={batch} />
        </Across>
      ) : null}
      {open && (parent || mayHaveTranslations(batch)) ? (
        <Inside batch={batch} {...actions} />
      ) : null}
    </>
  );
};

const cancelledWords = ({ id }: Batch, { stopped, refused }: Stopped) => {
  if (refused)
    return `Batch ${id} was cancelled in part: ${stopped} inside it ${stopped === 1 ? "is" : "are"} being cancelled, and ${refused} would not stop. Monitor it, then cancel it again.`;
  return stopped === 0
    ? `Nothing inside batch ${id} was running, and nothing more will start.`
    : `Batch ${id} is being cancelled.`;
};

const CancelQuestion = ({
  batch,
  onClose,
  onConfirm,
}: { batch: Batch; onClose: () => void; onConfirm: () => void }) => (
  <Question
    title={`Cancel batch ${batch.id}?`}
    onClose={onClose}
    answers={
      <>
        <AdminButton onClick={onClose}>Keep It</AdminButton>
        <AdminButton kind="danger" onClick={onConfirm}>
          Cancel Batch
        </AdminButton>
      </>
    }
  >
    <p>{`${nameOf(batch)}. The requests that have not run yet will not run.`}</p>
    <p>
      What OpenAI has already answered is still paid for. Answers that are not
      saved yet will not be saved.
    </p>
  </Question>
);

export const BatchList = ({ attempt }: { attempt: Attempt }) => {
  const queryClient = useQueryClient();
  const [limit, setLimit] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Batch | null>(null);
  const batches = useQuery({
    queryKey: [...BATCHES_KEY, "list", limit],
    queryFn: () => getBatches(limit),
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
  });

  const act = async (...what: Parameters<Attempt>) => {
    setBusy(true);
    await attempt(...what);
    queryClient.invalidateQueries({
      queryKey: BATCHES_KEY,
      predicate: (query) => !isNow(query),
    });
    setBusy(false);
  };

  const look = async (batch: Batch) => {
    const found = await check(batch);
    if (found && !isParent(batch))
      for (const status of [batch.status, (found as Now).status])
        queryClient.setQueryData(nowKey(batch, status), found);
    return found;
  };

  const monitor = (batch: Batch) =>
    act(() => look(batch), {
      done: (found) =>
        `Batch ${batch.id}: ${wordsFor(found as Awaited<ReturnType<typeof check>>)}.`,
      failed: `Batch ${batch.id} could not be checked. Try again.`,
    });

  const monitorAll = () =>
    act(checkAll, {
      done: "The active batches are being checked. Refresh the list in a minute.",
      failed: "The active batches are not being checked. Try again.",
    });

  const stop = (batch: Batch) => {
    setAsking(null);
    const stopIt = async () => {
      const stopped = await cancel(batch);
      if (!isParent(batch)) await look(batch).catch(() => null);
      return stopped;
    };
    act(stopIt, {
      done: (stopped) => cancelledWords(batch, stopped as Stopped),
      failed: refusedOr(
        `Batch ${batch.id} was not cancelled. Monitor it, then try again.`,
        `We couldn’t confirm that batch ${batch.id} was cancelled. Monitor it before you try again.`,
      ),
    });
  };

  return (
    <Part title="All Batches">
      <div className={parts.several}>
        <AdminButton off={busy} onClick={monitorAll}>
          Monitor All Active Batches
        </AdminButton>
      </div>
      <Listing
        what="the batches"
        empty="No batches yet."
        items={batches.data}
        failed={batches.isError}
        onRetry={batches.refetch}
      >
        {(all) => (
          <>
            <WideTable>
              <thead>
                <tr>
                  {COLUMNS.map((column) => (
                    <th key={column} scope="col">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {all.map((batch) => (
                  <Row
                    key={batch.id}
                    batch={batch}
                    busy={busy}
                    onCheck={monitor}
                    onCancel={setAsking}
                  />
                ))}
              </tbody>
            </WideTable>
            {all.length >= limit ? (
              <div className={styles.more}>
                <p className={parts.note}>{`The newest ${all.length}.`}</p>
                <AdminButton onClick={() => setLimit(limit + PAGE)}>
                  Show More
                </AdminButton>
              </div>
            ) : null}
          </>
        )}
      </Listing>
      {asking ? (
        <CancelQuestion
          batch={asking}
          onClose={() => setAsking(null)}
          onConfirm={() => stop(asking)}
        />
      ) : null}
    </Part>
  );
};
