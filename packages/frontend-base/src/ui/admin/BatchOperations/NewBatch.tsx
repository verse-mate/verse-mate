import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { bibleVersions } from "../../../utils/bible-versions";
import { testaments } from "../../../utils/testaments";
import { EFFORTS, MODELS, isWholeNumber } from "../Playground/setup";
import { AdminButton } from "../frame/AdminButton";
import { Check } from "../frame/Check";
import { Field } from "../frame/Field";
import { Options } from "../frame/Options";
import { type Attempt, refusedOr } from "../frame/Outcome";
import { Part } from "../frame/Part";
import parts from "../frame/parts.module.css";
import styles from "./BatchOperations.module.css";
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

const said = ([{ name, reason }]: Missed[]) => `${name}: “${reason}”`;

const created =
  (what: string) =>
  ({ asked, missed }: Started) =>
    missed.length
      ? `${what} was created, but ${missed.length} of its ${asked} parts did not start. ${said(missed)}`
      : `${what} was created.`;

const notCreated = (what: string, inParts: boolean) => (error: unknown) => {
  const { status } = error as { status?: number };
  if (error instanceof NoneStarted)
    return `${what} did not start: none of its ${error.missed.length} parts did. ${said(error.missed)}`;
  if (error === NOTHING_TO_WRITE || (status === 404 && !inParts))
    return `${what} was not created. There is nothing new to write, or no text to start from.`;
  if (status === 409)
    return `${what} was not created. No prompt is active for it. Look at Prompts.`;
  return refusedOr(
    inParts
      ? `${what} was not created in full. Look at the list for what did start before you try again.`
      : `${what} was not created. Try again.`,
    `We couldn’t confirm that ${what.charAt(0).toLowerCase()}${what.slice(1)} was created. Look at the list in a few minutes before you try again: each batch is paid for.`,
  )(error);
};

interface SettingsProps {
  chosen: Chosen;
  onChange: (more: Partial<Chosen>) => void;
}

const Settings = ({ chosen, onChange }: SettingsProps) => (
  <>
    <div className={`${parts.numbers} ${styles.settings}`}>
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

export const NewBatch = ({ attempt }: { attempt: Attempt }) => {
  const queryClient = useQueryClient();
  const [chosen, setChosen] = useState(FIRST);
  const [languages, setLanguages] = useState(NO_LANGUAGES);
  const [topicBatch, setTopicBatch] = useState(NO_TOPIC_BATCH);
  const [asking, setAsking] = useState<string | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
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
    setCreating(
      `${what} is being created.${inParts ? " This takes a few minutes." : ""}`,
    );
    await attempt(send, {
      done: created(what),
      failed: notCreated(what, inParts),
    });
    queryClient.invalidateQueries({ queryKey: BATCHES_KEY });
    setCreating(null);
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
