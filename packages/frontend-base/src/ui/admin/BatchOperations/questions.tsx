import { useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useState } from "react";
import { EFFORTS, MODELS } from "../Playground/setup";
import { AdminButton } from "../frame/AdminButton";
import { Check } from "../frame/Check";
import { CodeField, languageOf } from "../frame/CodeField";
import { Listing } from "../frame/Listing";
import { Options } from "../frame/Options";
import { Question } from "../frame/Question";
import parts from "../frame/parts.module.css";
import { counted } from "../frame/words";
import styles from "./BatchOperations.module.css";
import { bookIn, labelOf, placeIn } from "./batches";
import { type Chosen, getAffected } from "./batchesAdminApi";
import { optionOf, useLanguages } from "./languages";

const named = (options: { key: string; value: string }[], one: string) =>
  options.find(({ key }) => key === one)?.value ?? one;

const FACTS = {
  "Bible Version": ({ version }: Chosen) => version,
  "Explanation Types": ({ types }: Chosen) => types.map(labelOf).join(", "),
  Model: ({ model }: Chosen) => named(MODELS, model),
  "Effort Level": ({ effort }: Chosen) => named(EFFORTS, effort),
  "Max Tokens": ({ maxTokens }: Chosen) => maxTokens,
  "Existing Explanations": ({ skipExisting }: Chosen) =>
    skipExisting ? "Kept, and not written again" : "Written again",
};

type Fact = keyof typeof FACTS;

export const Facts = ({ chosen, facts }: { chosen: Chosen; facts: Fact[] }) => (
  <dl className={parts.facts}>
    {facts.map((fact) => (
      <Fragment key={fact}>
        <dt>{fact}</dt>
        <dd>{FACTS[fact](chosen)}</dd>
      </Fragment>
    ))}
  </dl>
);

const Translations = ({ chosen }: { chosen: Chosen }) => {
  const { book, chapters, types } = chosen;
  const affected = useQuery({
    queryKey: ["admin-batch-affected", book, chapters, types],
    queryFn: () => getAffected(chosen),
  });
  return (
    <Listing
      what="the translations"
      empty="Nothing here has been translated yet, so no translation is made again."
      items={affected.data}
      failed={affected.isError}
      onRetry={affected.refetch}
    >
      {(languages) => (
        <ul className={styles.languages}>
          {languages.map(({ language_code, language_name, count }) => (
            <li key={language_code}>
              {`${language_name} (${language_code}): ${counted(count, "explanation")}`}
            </li>
          ))}
        </ul>
      )}
    </Listing>
  );
};

export const PaidFor = () => (
  <p>
    A batch is paid for by what it reads and writes, at the price of the model.
  </p>
);

const MadeAgain = () => (
  <p>
    When it ends, the translations that exist for what it wrote are made again.
    They are paid for too.
  </p>
);

export interface AskedProps {
  chosen: Chosen;
  onClose: () => void;
  onStart: () => void;
}

interface StartProps extends AskedProps {
  title: string;
  answer: string;
  danger?: boolean;
  off?: boolean;
  children: ReactNode;
}

export const Start = ({
  title,
  answer,
  danger,
  off,
  onClose,
  onStart,
  children,
}: Omit<StartProps, "chosen">) => (
  <Question
    wide
    title={title}
    onClose={onClose}
    answers={
      <>
        <AdminButton onClick={onClose}>Cancel</AdminButton>
        <AdminButton
          kind={danger ? "danger" : "main"}
          off={off}
          onClick={onStart}
        >
          {answer}
        </AdminButton>
      </>
    }
  >
    {children}
  </Question>
);

export const CreateQuestion = ({ chosen, ...answers }: AskedProps) => (
  <Start
    {...answers}
    title={`Create a batch for ${placeIn(chosen)}?`}
    answer="Create Batch"
  >
    <Facts
      chosen={chosen}
      facts={[
        "Bible Version",
        "Explanation Types",
        "Model",
        "Effort Level",
        "Max Tokens",
        "Existing Explanations",
      ]}
    />
    <PaidFor />
    <MadeAgain />
    {chosen.book && !chosen.skipExisting ? (
      <Translations chosen={chosen} />
    ) : null}
  </Start>
);

export const RegenerateQuestion = ({ chosen, ...answers }: AskedProps) => (
  <Start
    {...answers}
    danger
    title={`Regenerate ${placeIn(chosen)}?`}
    answer="Regenerate"
  >
    <p>
      The new text takes the place of what readers see now in everything chosen
      here.
    </p>
    <Facts
      chosen={chosen}
      facts={[
        "Bible Version",
        "Explanation Types",
        "Model",
        "Effort Level",
        "Max Tokens",
      ]}
    />
    <PaidFor />
    <MadeAgain />
    {chosen.book ? <Translations chosen={chosen} /> : null}
  </Start>
);

export const RephraseQuestion = ({ chosen, ...answers }: AskedProps) => (
  <Start {...answers} title={`Rephrase ${bookIn(chosen)}?`} answer="Rephrase">
    <p>
      Every active explanation is written again in other words, of any type.
    </p>
    <Facts
      chosen={chosen}
      facts={["Bible Version", "Model", "Effort Level", "Max Tokens"]}
    />
    <PaidFor />
  </Start>
);

export interface Languages {
  source: string;
  listed: string;
  written: string;
}

export const NO_LANGUAGES: Languages = { source: "", listed: "", written: "" };

export interface TranslateQuestionProps extends Omit<AskedProps, "onStart"> {
  languages: Languages;
  onChoose: (languages: Languages) => void;
  onStart: (source: string, target: { code: string; name: string }) => void;
}

export const TranslateQuestion = ({
  chosen,
  languages: { source, listed, written },
  onChoose,
  onStart,
  onClose,
}: TranslateQuestionProps) => {
  const languages = useLanguages();
  const from = source || languages.english;
  const target = languageOf(written.trim() || listed);
  const same = target?.code === from;
  const ready = from !== "" && target !== null && !same;

  return (
    <Start
      title={`Translate ${placeIn(chosen)}?`}
      answer={ready ? `Translate to ${target.name}` : "Translate"}
      off={!ready}
      onClose={onClose}
      onStart={() => ready && onStart(from, target)}
    >
      <Listing
        what="the languages"
        empty="No language has explanations yet."
        items={languages.data}
        failed={languages.isError}
        onRetry={languages.refetch}
      >
        {(all) => (
          <div className={parts.numbers}>
            <Options
              label="From"
              options={all.map(optionOf)}
              value={from}
              onChange={(source) => onChoose({ source, listed, written })}
            />
            <Options
              label="To"
              options={[
                { key: "", value: "Choose a language" },
                ...all.map(optionOf),
              ]}
              value={listed}
              onChange={(listed) => onChoose({ source, listed, written: "" })}
            />
          </div>
        )}
      </Listing>
      <CodeField
        label="Or a language that is not in the list"
        hint="A code, such as pt-BR."
        code={written}
        onChange={(written) => onChoose({ source, listed, written })}
      />
      {same ? (
        <p role="alert" className={parts.fieldError}>
          Choose two different languages.
        </p>
      ) : null}
      <Facts
        chosen={chosen}
        facts={[
          "Explanation Types",
          "Model",
          "Effort Level",
          "Max Tokens",
          "Existing Explanations",
        ]}
      />
      <PaidFor />
    </Start>
  );
};

export interface HighlightQuestionProps extends Omit<AskedProps, "onStart"> {
  onStart: (skipExisting: boolean) => void;
}

export const HighlightQuestion = ({
  chosen,
  onStart,
  onClose,
}: HighlightQuestionProps) => {
  const [skipExisting, setSkipExisting] = useState(false);
  return (
    <Start
      title={`Create auto-highlights for ${bookIn(chosen)}?`}
      answer="Create Batch"
      onClose={onClose}
      onStart={() => onStart(skipExisting)}
    >
      <Check
        label="Skip the books that already have auto-highlights"
        on={skipExisting}
        onChange={setSkipExisting}
      />
      <Facts chosen={chosen} facts={["Model", "Effort Level"]} />
      <p>
        To change the book, the model or the effort, cancel and choose again.
      </p>
      <PaidFor />
    </Start>
  );
};
