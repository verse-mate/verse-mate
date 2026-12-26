import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
  type Decision,
  type Item,
  ME,
  NOW,
  type Verdict,
  say,
  send,
} from "./api";
import { because, canStop, choices, first, opening, worried } from "./copy";

export type Asked = {
  id: Verdict;
  stop?: boolean;
  reason?: string;
  failed?: boolean;
};

export function Dialog({
  title,
  onClose,
  children,
}: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    heading.current?.focus();
    return () => opener?.focus?.();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="adm-dialog"
      aria-modal="true"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id={id} ref={heading} tabIndex={-1}>
        {title}
      </h2>
      {children}
    </dialog>
  );
}

export function Switch({
  label,
  on,
  onChange,
}: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      className="adm-switch"
      onClick={() => onChange(!on)}
    >
      <span className="grow">{label}</span>
      <span className="track" aria-hidden />
    </button>
  );
}

function Said({ item }: { item: Item }) {
  if (item.covered && item.kind !== "reported_person")
    return <p className="adm-label">{because(item)}</p>;
  return item.body ? (
    <blockquote className="adm-said">{opening(item.body)}</blockquote>
  ) : null;
}

function Answered({
  name,
  value,
  missing,
  onChange,
}: {
  name: string;
  value?: boolean;
  missing: boolean;
  onChange: (value: boolean) => void;
}) {
  const answers: [boolean, string][] = [
    [true, `I wrote to ${name}`],
    [false, "Nobody wrote"],
  ];
  return (
    <fieldset
      className="adm-answers"
      aria-describedby={missing ? "unanswered" : undefined}
    >
      <legend>{`${name} may be in danger. Did you write?`}</legend>
      {answers.map(([answer, label]) => (
        <label key={label}>
          <input
            type="radio"
            name="answered"
            checked={value === answer}
            onChange={() => onChange(answer)}
          />
          {label}
        </label>
      ))}
      {missing ? (
        <p id="unanswered" className="adm-error">
          {`Say whether you wrote to ${name}.`}
        </p>
      ) : null}
    </fieldset>
  );
}

export function Confirm({
  item,
  asked,
  onClose,
  onDone,
}: {
  item: Item;
  asked: Asked;
  onClose: () => void;
  onDone: (decision: Decision) => void;
}) {
  const name = first(item.person?.name);
  const choice = choices(item).find(({ id }) => id === asked.id);
  const danger = worried(item);
  const box = useRef<HTMLDivElement>(null);
  const [answered, setAnswered] = useState<boolean>();
  const [stop, setStop] = useState(asked.stop ?? false);
  const [reason, setReason] = useState(asked.reason ?? "");
  const [missing, setMissing] = useState(false);
  const [failed, setFailed] = useState(asked.failed ?? false);
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  if (!choice) return null;
  const save = async () => {
    if (danger && answered === undefined) {
      setMissing(true);
      box.current?.querySelector("input")?.focus();
      return;
    }
    if (stop && !reason.trim()) {
      setMissing(true);
      field.current?.focus();
      return;
    }
    setSaving(true);
    setFailed(false);
    try {
      await send(`/admin/moderation/items/${item.id}/decisions`, {
        decision: choice.id,
        stop,
        reason,
        answered,
      });
    } catch {
      setFailed(true);
      setSaving(false);
      return;
    }
    const also = danger
      ? answered
        ? ` You wrote to ${name}.`
        : ` Nobody wrote to ${name}.`
      : stop
        ? ` ${name} can’t comment any more.`
        : "";
    say(`${choice.after(item)}${also}`);
    onDone({
      what: choice.id,
      by: ME,
      at: NOW.toISOString(),
      stopped: stop,
      answered,
    });
  };
  const confirm = (
    <button
      type="button"
      className={`adm-button ${choice.danger || stop ? "danger" : "main"}`}
      disabled={saving}
      onClick={save}
    >
      {stop ? `${choice.label} and Stop` : choice.label}
    </button>
  );
  const cancel = (
    <button type="button" className="adm-button" onClick={onClose}>
      Cancel
    </button>
  );
  return (
    <Dialog title={choice.ask(name)} onClose={onClose}>
      <Said item={item} />
      <p>{choice.effect(item)}</p>
      {item.person?.stopped ? <p>{`${name} still can’t comment.`}</p> : null}
      {danger ? (
        <div ref={box}>
          <Answered
            name={name}
            value={answered}
            missing={missing}
            onChange={(value) => {
              setAnswered(value);
              setMissing(false);
            }}
          />
        </div>
      ) : null}
      {canStop(item, choice.id) ? (
        <div className="stop">
          <Switch
            label={`Stop ${name} from commenting`}
            on={stop}
            onChange={setStop}
          />
          {stop ? (
            <>
              <p className="adm-label">
                {`${name} can’t send comments. Everything else keeps working, and earlier comments stay.`}
              </p>
              <label className="adm-field">
                <span>Reason, for the team</span>
                <textarea
                  ref={field}
                  rows={3}
                  value={reason}
                  aria-invalid={missing || undefined}
                  aria-describedby={missing ? "missing" : undefined}
                  onChange={(event) => {
                    setReason(event.target.value);
                    setMissing(false);
                  }}
                />
              </label>
              {missing ? (
                <p id="missing" className="adm-error">
                  Write a reason to stop {name}.
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
      {failed ? (
        <p className="adm-error" role="alert">
          This wasn’t saved, and nothing changed. Try again.
        </p>
      ) : null}
      <div className={`adm-buttons ${stop ? "stacked" : ""}`}>
        {stop ? (
          <>
            {confirm}
            {cancel}
          </>
        ) : (
          <>
            {cancel}
            {confirm}
          </>
        )}
      </div>
    </Dialog>
  );
}
