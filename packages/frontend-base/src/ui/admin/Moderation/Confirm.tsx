import { useId, useRef, useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { AdminSwitch } from "../frame/AdminSwitch";
import { Field } from "../frame/Field";
import { Question } from "../frame/Question";
import { Quote } from "./Quote";
import {
  type Choice,
  becauseOf,
  canStopWith,
  first,
  opening,
  worried,
} from "./copy";
import styles from "./moderation.module.css";
import { type Item, type Outcome, decide, whyNotSaved } from "./moderationApi";

const REASON_LIMIT = 500;

function WhatItIsAbout({ item }: { item: Item }) {
  if (item.covered) return <p className={styles.note}>{becauseOf(item)}</p>;
  if (item.kind === "reported_person") return null;
  return item.body ? (
    <Quote language={item.language}>{opening(item.body)}</Quote>
  ) : null;
}

function DidYouWrite({
  name,
  wrote,
  missing,
  onAnswer,
}: {
  name: string;
  wrote?: boolean;
  missing: boolean;
  onAnswer: (wrote: boolean) => void;
}) {
  const id = useId();
  const answers: [boolean, string][] = [
    [true, `I wrote to ${name}`],
    [false, "Nobody wrote"],
  ];
  return (
    <fieldset
      className={styles.didYouWrite}
      aria-describedby={missing ? id : undefined}
    >
      <legend>{name} may be in danger. Did you write?</legend>
      {answers.map(([answer, label]) => (
        <label key={label}>
          <input
            type="radio"
            name={`${id}wrote`}
            checked={wrote === answer}
            onChange={() => onAnswer(answer)}
          />
          {label}
        </label>
      ))}
      {missing ? (
        <p id={id} className={styles.error}>
          Say whether you wrote to {name}.
        </p>
      ) : null}
    </fieldset>
  );
}

const alsoDone = (name: string, wrote?: boolean, stopped?: boolean) => {
  if (stopped) return ` ${name} can’t comment any more.`;
  if (wrote === undefined) return "";
  return wrote ? ` You wrote to ${name}.` : ` Nobody wrote to ${name}.`;
};

export interface ConfirmProps {
  item: Item;
  choice: Choice;
  onClose: () => void;
  onAnswer: (answer: Outcome | null, done: string) => Promise<void>;
}

export function Confirm({ item, choice, onClose, onAnswer }: ConfirmProps) {
  const name = first(item.person?.name) || "This person";
  const asksWrote = worried(item);
  const [wrote, setWrote] = useState(choice.wrote);
  const [stop, setStop] = useState(false);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const questions = useRef<HTMLDivElement>(null);

  const askFor = (field: string) => {
    setMissing(true);
    questions.current?.querySelector<HTMLElement>(field)?.focus();
  };

  const save = async () => {
    if (asksWrote && wrote === undefined) return askFor("[type=radio]");
    if (stop && !reason.trim()) return askFor("textarea");
    setSaving(true);
    setFailed(null);
    try {
      const answer = await decide(item.id, {
        state: item.state,
        decision: choice.decision,
        ...(wrote === undefined ? {} : { wrote }),
        ...(stop ? { stop_reason: reason } : {}),
      });
      const also = asksWrote || stop ? alsoDone(name, wrote, stop) : "";
      await onAnswer(answer, choice.after + also);
    } catch (error) {
      setFailed(whyNotSaved(error));
      setSaving(false);
    }
  };

  const stops = `${name} can’t send comments.`;

  const confirm = (
    <AdminButton
      key="confirm"
      kind={choice.danger || stop ? "danger" : "main"}
      off={saving}
      onClick={save}
    >
      {stop ? `${choice.confirm} and Stop` : choice.confirm}
    </AdminButton>
  );
  const cancel = (
    <AdminButton key="cancel" off={saving} onClick={onClose}>
      Cancel
    </AdminButton>
  );

  return (
    <Question
      title={choice.ask}
      onClose={onClose}
      stacked={stop}
      saving={saving}
      answers={stop ? [confirm, cancel] : [cancel, confirm]}
    >
      <WhatItIsAbout item={item} />
      <p>{choice.effect}</p>
      {item.person?.stopped ? <p>{name} still can’t comment.</p> : null}
      <div ref={questions} className={styles.questions}>
        {asksWrote ? (
          <DidYouWrite
            name={name}
            wrote={wrote}
            missing={missing}
            onAnswer={(answer) => {
              setWrote(answer);
              setMissing(false);
            }}
          />
        ) : null}
        {canStopWith(item, choice) ? (
          <div className={styles.stop}>
            <AdminSwitch
              label={`Stop ${name} from commenting`}
              effect={`While this is on, ${stops}`}
              on={stop}
              onChange={(on) => {
                setStop(on);
                setMissing(false);
              }}
            />
            {stop ? (
              <>
                <p className={styles.note}>
                  {stops} Everything else keeps working, and earlier comments
                  stay.
                </p>
                <Field
                  label="Reason, for the team"
                  error={missing ? `Write a reason to stop ${name}.` : null}
                >
                  <textarea
                    rows={3}
                    required
                    maxLength={REASON_LIMIT}
                    value={reason}
                    onChange={(event) => {
                      setReason(event.target.value);
                      setMissing(false);
                    }}
                  />
                </Field>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      <div role="alert">
        {failed ? <p className={styles.error}>{failed}</p> : null}
      </div>
    </Question>
  );
}
