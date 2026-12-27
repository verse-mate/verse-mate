import { useQuery } from "@tanstack/react-query";
import { CATEGORIES, getTopicsByCategory } from "../Topics/topicsAdminApi";
import { Check } from "../frame/Check";
import { CodeField, languageOf } from "../frame/CodeField";
import { NotLoaded } from "../frame/Listing";
import { Options } from "../frame/Options";
import parts from "../frame/parts.module.css";
import { useTryAgain } from "../frame/useTryAgain";
import { TYPES, TypeChoice } from "./TypeChoice";
import type { Chosen, TopicBatch } from "./batchesAdminApi";
import { useLanguages } from "./languages";
import { Facts, PaidFor, Start } from "./questions";

const KINDS = [
  { key: "", value: "Choose a type" },
  { key: "discovery", value: "Discovery" },
  { key: "references", value: "References" },
  { key: "explanations", value: "Explanations" },
  { key: "translate", value: "Translate" },
];

const TRANSLATES = [
  { key: "all", value: "Names and explanations" },
  { key: "names", value: "Names only" },
  { key: "explanations", value: "Explanations only" },
];

const SKIPS: Record<string, { label: string; on: string; off: string }> = {
  references: {
    label: "Skip topics that have references",
    on: "Only topics without any reference are read.",
    off: "Topics that have references get a new version of them.",
  },
  explanations: {
    label: "Skip topics that have explanations",
    on: "Only topics without explanations of these types, in this language, are written.",
    off: "Topics that have explanations get a new version of them.",
  },
  translate: {
    label: "Skip what is already translated",
    on: "Only what has no translation in this language is translated.",
    off: "What is already translated is translated again.",
  },
};

export type TopicChoice = Omit<TopicBatch, "language" | "source"> & {
  language?: string;
  source?: string;
};

export const NO_TOPIC_BATCH: TopicChoice = {
  kind: "",
  category: CATEGORIES[0].id,
  topic: "",
  types: TYPES,
  withReferences: [],
  translates: "all",
  target: "",
  skipExisting: false,
};

const isReady = (batch: TopicBatch) => {
  const written = batch.types.length > 0;
  if (batch.kind === "explanations")
    return written && languageOf(batch.language) !== null;
  if (batch.kind === "translate")
    return (
      (written || batch.translates === "names") &&
      languageOf(batch.source) !== null &&
      languageOf(batch.target) !== null
    );
  return batch.kind !== "";
};

const codeIn = (written: string) => languageOf(written)?.code ?? "";

const ALL_TOPICS = { key: "", value: "All topics in the category" };

const TopicField = ({
  category,
  topic,
  onChange,
}: {
  category: string;
  topic: string;
  onChange: (topic: string) => void;
}) => {
  const topics = useQuery({
    queryKey: ["admin-topics-of", category],
    queryFn: () => getTopicsByCategory(category),
  });
  const { trying, tryAgain } = useTryAgain(topics.refetch);
  return (
    <>
      <Options
        label="Topic (optional)"
        hint={topics.isPending ? "Loading the topics." : undefined}
        options={[
          ALL_TOPICS,
          ...(topics.data ?? []).map(({ topic_id, name }) => ({
            key: topic_id,
            value: name,
          })),
        ]}
        value={topic}
        onChange={onChange}
      />
      {topics.isError || trying ? (
        <NotLoaded what="the topics" trying={trying} onRetry={tryAgain} />
      ) : null}
    </>
  );
};

export interface TopicQuestionProps {
  chosen: Chosen;
  choice: TopicChoice;
  onChoose: (choice: TopicChoice) => void;
  onClose: () => void;
  onStart: (batch: TopicBatch) => void;
}

export const TopicQuestion = ({
  chosen,
  choice,
  onChoose,
  onClose,
  onStart,
}: TopicQuestionProps) => {
  const { english } = useLanguages();
  const { kind, types } = choice;
  const batch: TopicBatch = {
    ...choice,
    language: choice.language ?? english,
    source: choice.source ?? english,
  };
  const skips = SKIPS[kind];
  const writesTypes =
    kind === "explanations" ||
    (kind === "translate" && choice.translates !== "names");
  const canCarryReferences = types.filter((type) => type !== "byline");
  const choose = (more: Partial<TopicChoice>) =>
    onChoose({ ...choice, ...more });

  const start = () =>
    onStart({
      ...batch,
      language: codeIn(batch.language),
      source: codeIn(batch.source),
      target: codeIn(batch.target),
    });

  return (
    <Start
      title="Create a topic batch"
      answer="Create Batch"
      off={!isReady(batch)}
      onClose={onClose}
      onStart={start}
    >
      <Options
        label="Topic Batch Type"
        options={KINDS}
        value={kind}
        onChange={(kind) => choose({ kind })}
      />
      {skips ? (
        <>
          <Options
            label="Topic Category"
            options={CATEGORIES.map(({ id, many }) => ({
              key: id,
              value: many,
            }))}
            value={choice.category}
            onChange={(category) => choose({ category, topic: "" })}
          />
          <TopicField
            category={choice.category}
            topic={choice.topic}
            onChange={(topic) => choose({ topic })}
          />
        </>
      ) : null}
      {kind === "explanations" ? (
        <CodeField
          label="Language Code"
          hint="A code, such as en-US."
          code={batch.language}
          onChange={(language) => choose({ language })}
        />
      ) : null}
      {kind === "translate" ? (
        <>
          <Options
            label="What to Translate"
            options={TRANSLATES}
            value={choice.translates}
            onChange={(translates) => choose({ translates })}
          />
          <CodeField
            label="Source Language Code"
            hint="A code, such as en-US."
            code={batch.source}
            onChange={(source) => choose({ source })}
          />
          <CodeField
            label="Target Language Code"
            hint="A code, such as es-ES."
            code={batch.target}
            onChange={(target) => choose({ target })}
          />
        </>
      ) : null}
      {writesTypes ? (
        <TypeChoice
          needed
          legend="Explanation Types"
          chosen={types}
          onChange={(types) => choose({ types })}
        />
      ) : null}
      {kind === "explanations" ? (
        <div>
          {canCarryReferences.length ? (
            <TypeChoice
              legend="Give the AI the references of the topic for"
              types={canCarryReferences}
              chosen={choice.withReferences}
              onChange={(withReferences) => choose({ withReferences })}
            />
          ) : null}
          <p className={parts.note}>A byline always gets the references.</p>
        </div>
      ) : null}
      {skips ? (
        <div>
          <Check
            label={skips.label}
            on={choice.skipExisting}
            onChange={(skipExisting) => choose({ skipExisting })}
          />
          <p className={parts.note}>
            {choice.skipExisting ? skips.on : skips.off}
          </p>
        </div>
      ) : null}
      {kind ? (
        <>
          <Facts chosen={chosen} facts={["Model", "Effort Level"]} />
          <PaidFor />
        </>
      ) : null}
    </Start>
  );
};
