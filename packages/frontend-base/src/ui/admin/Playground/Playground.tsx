"use client";

import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { bibleVersions } from "../../../utils/bible-versions";
import { testaments } from "../../../utils/testaments";
import {
  PROMPTS_KEY,
  type Prompt,
  changedMeanwhile,
  getPrompts,
  savePrompt,
} from "../PromptManagement/promptsAdminApi";
import { AdminButton } from "../frame/AdminButton";
import { Check } from "../frame/Check";
import { CodeField, languageOf } from "../frame/CodeField";
import { Field } from "../frame/Field";
import { Listing, LoadingRows, NotLoaded } from "../frame/Listing";
import { Options } from "../frame/Options";
import {
  type Attempt,
  FollowedOutcome,
  refusedOr,
  useOutcome,
} from "../frame/Outcome";
import { Part } from "../frame/Part";
import { Question } from "../frame/Question";
import { SectionPage } from "../frame/SectionPage";
import { chaptersOf } from "../frame/chapters";
import { whileFocusStays } from "../frame/focus";
import parts from "../frame/parts.module.css";
import { nameOf } from "../frame/sections";
import { useChange } from "../frame/useChange";
import { useTryAgain } from "../frame/useTryAgain";
import { Difference } from "./Difference";
import styles from "./Playground.module.css";
import {
  type Shown,
  type Trial,
  getActiveExplanation,
  run,
} from "./playgroundAdminApi";
import {
  EFFORTS,
  MODELS,
  type Setup,
  type Written,
  benchOf,
  isWholeNumber,
  keep,
  keptSetup,
  promptText,
  translatedText,
  trialOf,
  withText,
  withoutDraft,
} from "./setup";

const labelOf = ({ name, type, active }: Prompt) => {
  const about = [name === type ? null : type, active ? null : "inactive"];
  const said = about.filter(Boolean).join(", ");
  return said ? `${name} (${said})` : name;
};

const useActiveExplanation = (shown: Shown | null) =>
  useQuery({
    queryKey: ["admin-active-explanation", shown],
    queryFn: () => getActiveExplanation(shown as Shown),
    enabled: shown !== null,
  });

interface PromptFieldsProps {
  kind: "System" | "User";
  options: Prompt[];
  chosen: Prompt | undefined;
  written: Written;
  saving: boolean;
  onChoose: (id: number) => void;
  onWrite: (text: string) => void;
  onReset: () => void;
  onSave: (prompt: Prompt) => void;
}

const PromptFields = ({
  kind,
  options,
  chosen,
  written,
  saving,
  onChoose,
  onWrite,
  onReset,
  onSave,
}: PromptFieldsProps) => (
  <Part title={`${kind} Prompt`}>
    <div className={parts.narrow}>
      <Options
        label={`${kind} Prompt Name`}
        options={options.map((prompt) => ({
          key: String(prompt.id),
          value: labelOf(prompt),
        }))}
        value={String(chosen?.id)}
        onChange={(id) => onChoose(Number(id))}
      />
    </div>
    <Field label={`${kind} Prompt Text`} className={styles.text}>
      <textarea
        value={written.text}
        onChange={({ target }) => onWrite(target.value)}
      />
    </Field>
    <div className={parts.several}>
      {chosen && !chosen.isDefault ? (
        <AdminButton
          off={saving || !written.changed || !written.text.trim()}
          aria-label={`Save ${chosen.name}`}
          onClick={() => onSave(chosen)}
        >
          Save
        </AdminButton>
      ) : null}
      <AdminButton
        off={!written.changed}
        aria-label={`Reset ${chosen?.name}`}
        onClick={onReset}
      >
        Reset
      </AdminButton>
    </div>
    {chosen?.isDefault ? (
      <p className={parts.note}>
        A default prompt can be changed here to try it, but not saved.
      </p>
    ) : null}
  </Part>
);

interface TranslatedFieldsProps {
  children: ReactNode;
  words: string;
  explanation: ReturnType<typeof useActiveExplanation>;
  written: Written;
  onWrite: (text: string) => void;
  onReset: () => void;
}

const TranslatedFields = ({
  children,
  words,
  explanation,
  written,
  onWrite,
  onReset,
}: TranslatedFieldsProps) => {
  const { trying, tryAgain } = useTryAgain(explanation.refetch);
  return (
    <Part title="Text to Translate">
      <div className={`${parts.numbers} ${parts.long} ${parts.narrow}`}>
        {children}
      </div>
      {explanation.isError || trying ? (
        <NotLoaded what={`the ${words}`} trying={trying} onRetry={tryAgain} />
      ) : null}
      <Field
        label="Text"
        className={styles.text}
        hint={
          explanation.data === null
            ? `There is no ${words}, so write the text here.`
            : undefined
        }
      >
        <textarea
          value={written.text}
          onChange={({ target }) => onWrite(target.value)}
        />
      </Field>
      <div className={parts.several}>
        <AdminButton
          off={!written.changed}
          aria-label="Reset the text to translate"
          onClick={onReset}
        >
          Reset
        </AdminButton>
      </div>
    </Part>
  );
};

interface SettingsProps {
  setup: Setup;
  withContext: boolean;
  onChange: (change: Partial<Setup>) => void;
}

const Settings = ({ setup, withContext, onChange }: SettingsProps) => (
  <>
    <div className={`${parts.numbers} ${parts.long} ${parts.narrow}`}>
      <Options
        label="Book"
        options={testaments.map(({ n }) => ({ key: n, value: n }))}
        value={setup.bookName}
        onChange={(bookName) => onChange({ bookName, chapterNumber: 1 })}
      />
      <Options
        label="Chapter"
        options={chaptersOf(setup.bookName).map((number) => ({
          key: String(number),
          value: `Chapter ${number}`,
        }))}
        value={String(setup.chapterNumber)}
        onChange={(number) => onChange({ chapterNumber: Number(number) })}
      />
      <Options
        label="Bible Version"
        options={bibleVersions}
        value={setup.bibleVersion}
        onChange={(bibleVersion) => onChange({ bibleVersion })}
      />
      <Options
        label="Model"
        options={MODELS}
        value={setup.model}
        onChange={(model) => onChange({ model })}
      />
      <Options
        label="Effort"
        options={EFFORTS}
        value={setup.effort}
        onChange={(effort) => onChange({ effort })}
      />
      <Field
        label="Max Tokens"
        error={
          isWholeNumber(setup.maxOutputTokens)
            ? null
            : "Write a whole number, 1 or more."
        }
      >
        <input
          inputMode="numeric"
          autoComplete="off"
          value={setup.maxOutputTokens}
          onChange={({ target }) => onChange({ maxOutputTokens: target.value })}
        />
      </Field>
    </div>
    {withContext ? (
      <Check
        label="Send Chapter Context"
        on={setup.sendChapterContext}
        onChange={(sendChapterContext) => onChange({ sendChapterContext })}
      />
    ) : null}
  </>
);

interface Ran {
  words: string;
  shown: Shown | null;
  result: string;
}

const Active = ({ shown }: { shown: Shown }) => {
  const explanation = useActiveExplanation(shown);
  const { data } = explanation;
  return (
    <div className={styles.side}>
      <h3>Active Explanation</h3>
      <Listing
        what="the active explanation"
        empty={`${shown.book} ${shown.chapter} has no active ${shown.type}.`}
        items={data === undefined ? undefined : data === null ? [] : [data]}
        failed={explanation.isError}
        onRetry={explanation.refetch}
      >
        {([text]) => (
          <ReactMarkdown className={styles.markdown}>{text}</ReactMarkdown>
        )}
      </Listing>
    </div>
  );
};

const nameIn = (options: { key: string; value: string }[], one: string) =>
  options.find(({ key }) => key === one)?.value;

const wordsFor = (setup: Setup) =>
  [
    `${setup.bookName} ${setup.chapterNumber}`,
    nameIn(MODELS, setup.model),
    `${setup.effort} effort`,
  ].join(", ");

const Bench = ({
  prompts,
  attempt,
}: { prompts: Prompt[]; attempt: Attempt }) => {
  const [setup, setSetup] = useState(() => keptSetup(prompts));
  const [asking, setAsking] = useState<[Prompt, Written] | null>(null);
  const [running, setRunning] = useState(false);
  const [ran, setRan] = useState<Ran | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { saving, change } = useChange<Prompt[]>(attempt, PROMPTS_KEY);

  useEffect(() => keep(setup), [setup]);

  const bench = benchOf(setup, prompts);
  const { system, template, translates, shown } = bench;
  const explanation = useActiveExplanation(translates ? shown : null);
  const systemText = promptText(setup, system);
  const userText =
    translates && shown
      ? translatedText(setup, shown, explanation.data ?? "")
      : promptText(setup, template);
  const passage = `${setup.bookName} ${setup.chapterNumber}`;
  const ready =
    !running &&
    template !== undefined &&
    userText.text.trim() !== "" &&
    (!translates || languageOf(setup.translateTo) !== null) &&
    isWholeNumber(setup.maxOutputTokens);

  const alter = (more: Partial<Setup>) => setSetup({ ...setup, ...more });
  const write = (written: Written) => (text: string) =>
    setSetup(withText(setup, written, text));
  const reset = (written: Written) => () =>
    setSetup(withoutDraft(setup, written));

  const save = async ([prompt, written]: [Prompt, Written]) => {
    setAsking(null);
    const { text } = written;
    const saved = await change(
      () => savePrompt(prompt, text),
      {
        done: `${prompt.name} was saved.`,
        failed: (error) =>
          changedMeanwhile(error)
            ? `Someone else changed ${prompt.name} after you opened it, so it was not saved. Your text is still here. Press Save again to see what it changes now.`
            : refusedOr(
                `${prompt.name} was not saved. Your text is still here. Try again.`,
                `We couldn’t confirm that ${prompt.name} was saved. Check it in Prompts before you try again.`,
              )(error),
      },
      (known) =>
        known.map((one) =>
          one.kind === prompt.kind && one.id === prompt.id
            ? { ...one, text }
            : one,
        ),
    );
    if (saved)
      setSetup((now) =>
        now.drafts[written.key] === text ? withoutDraft(now, written) : now,
      );
  };

  const start = async () => {
    const fromHere = whileFocusStays();
    const trial: Trial = trialOf(setup, bench, systemText.text, userText.text);
    const words = wordsFor(setup);
    setRunning(true);
    const answered = await attempt(
      async () => setRan({ words, shown, result: await run(trial) }),
      {
        done: `The result for ${passage} is ready.`,
        failed: refusedOr(
          `${passage} was not run. Check the texts and the settings, then try again.`,
          `No answer arrived for ${passage}. It may still have used the AI. Try again.`,
        ),
      },
    );
    setRunning(false);
    if (answered) fromHere(() => heading.current?.focus());
  };

  const chooseTemplate = (selectedUserPrompt: number) =>
    alter({ selectedUserPrompt });

  return (
    <>
      <PromptFields
        kind="System"
        options={bench.systems}
        chosen={system}
        written={systemText}
        saving={saving}
        onChoose={(selectedSystemPrompt) => alter({ selectedSystemPrompt })}
        onWrite={write(systemText)}
        onReset={reset(systemText)}
        onSave={(prompt) => setAsking([prompt, systemText])}
      />
      {translates ? (
        <TranslatedFields
          words={`active ${template?.type} of ${passage}`}
          explanation={explanation}
          written={userText}
          onWrite={write(userText)}
          onReset={reset(userText)}
        >
          <Options
            label="Explanation"
            options={bench.templates.map(({ id, type }) => ({
              key: String(id),
              value: type,
            }))}
            value={String(template?.id)}
            onChange={(id) => chooseTemplate(Number(id))}
          />
          <CodeField
            label="Translate to"
            hint="Needed to run it. A code, such as pt-BR."
            code={setup.translateTo}
            onChange={(translateTo) => alter({ translateTo })}
          />
        </TranslatedFields>
      ) : (
        <PromptFields
          kind="User"
          options={bench.templates}
          chosen={template}
          written={userText}
          saving={saving}
          onChoose={chooseTemplate}
          onWrite={write(userText)}
          onReset={reset(userText)}
          onSave={(prompt) => setAsking([prompt, userText])}
        />
      )}
      <Part title="Chapter and Model">
        <Settings setup={setup} withContext={!translates} onChange={alter} />
        <div className={parts.several}>
          <AdminButton kind="main" off={!ready} onClick={start}>
            {running ? "Running" : "Run"}
          </AdminButton>
        </div>
      </Part>
      {running || ran ? (
        <Part
          heading={heading}
          title="Result"
          beside={running ? undefined : ran?.words}
        >
          {running || !ran ? (
            <LoadingRows what="the result" />
          ) : (
            <div className={styles.sides}>
              <div className={styles.side}>
                <h3>From the Playground</h3>
                {ran.result ? (
                  <ReactMarkdown className={styles.markdown}>
                    {ran.result}
                  </ReactMarkdown>
                ) : (
                  <p className={parts.note}>
                    The AI answered with no text. Max Tokens may be too low.
                  </p>
                )}
              </div>
              {ran.shown ? <Active shown={ran.shown} /> : null}
            </div>
          )}
        </Part>
      ) : null}
      {asking ? (
        <Question
          wide
          title={`Save ${asking[0].name}?`}
          onClose={() => setAsking(null)}
          answers={
            <>
              <AdminButton onClick={() => setAsking(null)}>Cancel</AdminButton>
              <AdminButton kind="main" onClick={() => save(asking)}>
                Save
              </AdminButton>
            </>
          }
        >
          <p>
            Everything the AI writes with this prompt from now on uses the new
            text.
          </p>
          <Difference saved={asking[1].saved} text={asking[1].text} />
        </Question>
      ) : null}
    </>
  );
};

export const Playground = () => {
  const { attempt, ...told } = useOutcome();
  const prompts = useQuery({ queryKey: PROMPTS_KEY, queryFn: getPrompts });

  return (
    <SectionPage title={nameOf("playground")}>
      <FollowedOutcome {...told} />
      <Listing
        what="the prompts"
        empty="No prompts yet. Create one in Prompts first."
        items={prompts.data}
        failed={prompts.isError}
        onRetry={prompts.refetch}
      >
        {(all) => <Bench prompts={all} attempt={attempt} />}
      </Listing>
    </SectionPage>
  );
};
