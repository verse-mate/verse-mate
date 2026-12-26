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
import { choices, first } from "./copy";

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
  const [stop, setStop] = useState(asked.stop ?? false);
  const [reason, setReason] = useState(asked.reason ?? "");
  const [missing, setMissing] = useState(false);
  const [failed, setFailed] = useState(asked.failed ?? false);
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  if (!choice) return null;
  const save = async () => {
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
      });
    } catch {
      setFailed(true);
      setSaving(false);
      return;
    }
    say(
      stop
        ? `${choice.after(item)} ${name} can’t comment any more.`
        : choice.after(item),
    );
    onDone({ what: choice.id, by: ME, at: NOW.toISOString(), stopped: stop });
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
      <p>{choice.effect(item)}</p>
      {item.person?.stopped ? null : (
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
      )}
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
