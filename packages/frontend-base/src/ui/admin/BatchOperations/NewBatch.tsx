import { useQueryClient } from "@tanstack/react-query";
import { atom } from "nanostores";
import { useState } from "react";
import { bibleVersions } from "../../../utils/bible-versions";
import { testaments } from "../../../utils/testaments";
import { useStore } from "../../../utils/use-store";
import { EFFORTS, MODELS, isWholeNumber } from "../Playground/setup";
import { AdminButton } from "../frame/AdminButton";
import { Check } from "../frame/Check";
import { Field } from "../frame/Field";
import { Options } from "../frame/Options";
import { type Attempt, refusedOr } from "../frame/Outcome";
import { Part } from "../frame/Part";
import parts from "../frame/parts.module.css";
import { counted } from "../frame/words";
import { ChapterChoice } from "./ChapterChoice";
import { NO_TOPIC_BATCH, TopicQuestion } from "./TopicQuestion";
import { TYPES, TypeChoice } from "./TypeChoice";
import { bookIn, placeIn } from "./batches";
import {
  BATCHES_KEY,
  type Chosen,
  type Missed,
  NOTHING_TO_WRITE,
  NoneStarted,
  type Started,
  type TopicBatch,
  createBatch,
  createTopicBatch,
  highlight,
  regenerate,
  rephrase,
  translate,
} from "./batchesAdminApi";
import {
  CreateQuestion,
  HighlightQuestion,
  NO_LANGUAGES,
  RegenerateQuestion,
  RephraseQuestion,
  TranslateQuestion,
} from "./questions";

const PRICES: Record<string, string> = {
  "gpt-6.1-sol": "$2.00/$10.00 per 1M tokens",
  "gpt-6.1-terra": "$1.00/$5.00 per 1M tokens",
  "gpt-6-luna": "$0.10/$0.50 per 1M tokens",
};

const EFFORT_MEANS: Record<string, string> = {
  low: "faster, less reasoning",
  medium: "balanced",
  high: "slower, more reasoning",
};

const FIRST: Chosen = {
  book: "",
  chapters: [],
  version: "NASB1995",
  model: "gpt-6.1-sol",
  effort: "medium",
  maxTokens: "50000",
  types: TYPES,
  skipExisting: false,
};

const BOOKS = [
  { key: "", value: "The whole Bible" },
  ...testaments.map(({ n, t }) => ({ key: n, value: `${n} (${t})` })),
];

const ACTIONS = [
  { kind: "create", name: "Create New Batch", needs: ["tokens", "types"] },
  {
    kind: "regenerate",
    name: "Regenerate Content",
    needs: ["tokens", "types"],
  },
  { kind: "rephrase", name: "Rephrase All Explanations", needs: ["tokens"] },
  {
    kind: "translate",
    name: "Translate All Explanations",
    needs: ["tokens", "types"],
  },
  { kind: "topics", name: "Create Topic Batch", needs: [] },
  { kind: "highlight", name: "Create Auto-Highlight Batch", needs: [] },
];

const reasonsIn = (missed: Missed[]) => [
  ...new Set(missed.map(({ reason }) => reason)),
];

const said = (missed: Missed[]) =>
  reasonsIn(missed)
    .map((reason) => {
      const names = missed
        .filter((one) => one.reason === reason)
        .map(({ name }) => name);
      return `${names.join(", ")}: “${reason}”`;
    })
    .join(" ");

const isUnsure = ({ unconfirmed }: Missed) => Boolean(unconfirmed);

const lacking = (missed: Missed[]) => {
  const unsure = missed.filter(isUnsure).length;
  const refused = missed.length - unsure;
  return [
    refused && `${counted(refused, "part")} did not start`,
    unsure && `${counted(unsure, "part")} could not be confirmed`,
  ]
    .filter(Boolean)
    .join(" and ");
};

const inside = (what: string) =>
  `${what.charAt(0).toLowerCase()}${what.slice(1)}`;

const created =
  (what: string) =>
  ({ asked, missed, kept, cancelled }: Started) =>
    [
      cancelled
        ? `${what} was cancelled while it was being created.${missed.length ? ` Before that, ${lacking(missed)}. ${said(missed)}` : ""}`
        : missed.length
          ? `${what} was created with ${asked - missed.length} of its ${counted(asked, "part")}: ${lacking(missed)}. ${said(missed)}`
          : `${what} was created.`,
      kept
        ? `${counted(kept, "part")} had nothing new to write and ${kept === 1 ? "was" : "were"} left out.`
        : null,
    ]
      .filter(Boolean)
      .join(" ");

const notCreated = (what: string) => (error: unknown) => {
  const { status } = error as { status?: number };
  if (error instanceof NoneStarted) {
    const { missed } = error;
    const [reason, ...others] = reasonsIn(missed);
    const why = others.length ? said(missed) : `“${reason}”`;
    if (!missed.some(isUnsure))
      return `${what} did not start, not even in part. ${why}`;
    return `We couldn’t confirm that ${inside(what)} started: ${lacking(missed)}. ${why}`;
  }
  if (error === NOTHING_TO_WRITE || status === 404)
    return `${what} was not created. There is nothing new to write, or no text to start from.`;
  if (status === 409)
    return `${what} was not created. No prompt is active for it. Look at Prompts.`;
  return refusedOr(
    `${what} was not created. Try again.`,
    `We couldn’t confirm that ${inside(what)} was created. Look for it in the list and at OpenAI before you try again: each batch is paid for.`,
  )(error);
};

interface SettingsProps {
  chosen: Chosen;
  onChange: (more: Partial<Chosen>) => void;
}

const Settings = ({ chosen, onChange }: SettingsProps) => (
  <>
    <div className={`${parts.numbers} ${parts.long}`}>
      <Options
        label="Book"
        options={BOOKS}
        value={chosen.book}
        onChange={(book) => onChange({ book, chapters: [] })}
      />
      <Options
        label="Bible Version"
        options={bibleVersions}
        value={chosen.version}
        onChange={(version) => onChange({ version })}
      />
      <Options
        label="Model"
        options={MODELS.map(({ key, value }) => ({
          key,
          value: `${value} (${PRICES[key]})`,
        }))}
        value={chosen.model}
        onChange={(model) => onChange({ model })}
      />
      <Options
        label="Effort Level"
        options={EFFORTS.map(({ key, value }) => ({
          key,
          value: `${value}: ${EFFORT_MEANS[key]}`,
        }))}
        value={chosen.effort}
        onChange={(effort) => onChange({ effort })}
      />
      <Field
        label="Max Tokens"
        error={
          isWholeNumber(chosen.maxTokens)
            ? null
            : "Write a whole number, 1 or more."
        }
      >
        <input
          inputMode="numeric"
          autoComplete="off"
          value={chosen.maxTokens}
          onChange={({ target }) => onChange({ maxTokens: target.value })}
        />
      </Field>
    </div>
    {chosen.book ? (
      <ChapterChoice
        key={chosen.book}
        book={chosen.book}
        chosen={chosen.chapters}
        onChange={(chapters) => onChange({ chapters })}
      />
    ) : null}
    <TypeChoice
      needed
      legend="Explanation Types"
      chosen={chosen.types}
      onChange={(types) => onChange({ types })}
    />
    <div>
      <Check
        label="Don’t replace existing explanations"
        on={chosen.skipExisting}
        onChange={(skipExisting) => onChange({ skipExisting })}
      />
      <p className={parts.note}>
        When checked, only chapters that have no explanation of the chosen types
        are written.
      </p>
    </div>
  </>
);

export const creatingNow = atom<string | null>(null);

export const NewBatch = ({ attempt }: { attempt: Attempt }) => {
  const queryClient = useQueryClient();
  const [chosen, setChosen] = useState(FIRST);
  const [languages, setLanguages] = useState(NO_LANGUAGES);
  const [topicBatch, setTopicBatch] = useState(NO_TOPIC_BATCH);
  const [asking, setAsking] = useState<string | null>(null);
  const creating = useStore(creatingNow);
  const wholeBible = chosen.book === "";
  const has: Record<string, boolean> = {
    tokens: isWholeNumber(chosen.maxTokens),
    types: chosen.types.length > 0,
  };

  const start = async (
    what: string,
    send: () => Promise<Started>,
    inParts = wholeBible,
  ) => {
    setAsking(null);
    creatingNow.set(
      `${what} is being created.${inParts ? " This takes a few minutes." : ""}`,
    );
    await attempt(send, {
      done: created(what),
      failed: notCreated(what),
    });
    queryClient.invalidateQueries({ queryKey: BATCHES_KEY });
    creatingNow.set(null);
  };

  const startTopics = (batch: TopicBatch) =>
    start(
      "The topic batch",
      () => createTopicBatch(batch, chosen),
      batch.kind === "translate" && batch.translates === "all",
    );

  const asked = { chosen, onClose: () => setAsking(null) };

  return (
    <Part title="Create New Batch">
      <Settings
        chosen={chosen}
        onChange={(more) => setChosen({ ...chosen, ...more })}
      />
      <div className={parts.several}>
        {ACTIONS.map(({ kind, name, needs }) => (
          <AdminButton
            key={kind}
            kind={kind === "create" ? "main" : "quiet"}
            off={creating !== null || !needs.every((need) => has[need])}
            onClick={() => setAsking(kind)}
          >
            {name}
          </AdminButton>
        ))}
      </div>
      <output className={parts.note}>{creating}</output>
      {asking === "create" ? (
        <CreateQuestion
          {...asked}
          onStart={() =>
            start(`The batch for ${placeIn(chosen)}`, () => createBatch(chosen))
          }
        />
      ) : null}
      {asking === "regenerate" ? (
        <RegenerateQuestion
          {...asked}
          onStart={() =>
            start(`The batch that regenerates ${placeIn(chosen)}`, () =>
              regenerate(chosen),
            )
          }
        />
      ) : null}
      {asking === "rephrase" ? (
        <RephraseQuestion
          {...asked}
          onStart={() =>
            start(`The batch that rephrases ${bookIn(chosen)}`, () =>
              rephrase(chosen),
            )
          }
        />
      ) : null}
      {asking === "translate" ? (
        <TranslateQuestion
          {...asked}
          languages={languages}
          onChoose={setLanguages}
          onStart={(source, { code, name }) =>
            start(
              `The batch that translates ${placeIn(chosen)} to ${name}`,
              () => translate(chosen, source, code),
            )
          }
        />
      ) : null}
      {asking === "topics" ? (
        <TopicQuestion
          {...asked}
          choice={topicBatch}
          onChoose={setTopicBatch}
          onStart={startTopics}
        />
      ) : null}
      {asking === "highlight" ? (
        <HighlightQuestion
          {...asked}
          onStart={(skipExisting) =>
            start(`The auto-highlight batch for ${bookIn(chosen)}`, () =>
              highlight(chosen, skipExisting),
            )
          }
        />
      ) : null}
    </Part>
  );
};
