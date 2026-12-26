"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useRef, useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { AdminSwitch } from "../frame/AdminSwitch";
import { Field } from "../frame/Field";
import { Listing } from "../frame/Listing";
import { FollowedOutcome, useOutcome } from "../frame/Outcome";
import { Question } from "../frame/Question";
import { SectionPage } from "../frame/SectionPage";
import { dayOf, when } from "../frame/dates";
import { focusSection } from "../frame/focus";
import parts from "../frame/parts.module.css";
import { nameOf } from "../frame/sections";
import styles from "./FeatureFlags.module.css";
import {
  type AdminFlag,
  type AdminPin,
  type FlagChanges,
  deleteFlag,
  getFlags,
  getPins,
  pinAccount,
  unpinAccount,
  updateFlag,
} from "./featureFlagsAdminApi";
import { rolloutAction } from "./rollout";

const FLAGS_KEY = ["admin-feature-flags"];

type Attempt = ReturnType<typeof useOutcome>["attempt"];

interface FlagProps {
  flag: AdminFlag;
  attempt: Attempt;
}

const notPinned = (email: string) => (error: unknown) => {
  const { status } = error as { status?: number };
  if (status === 404) return `No account has the email ${email}.`;
  if (status === 409) return `More than one account has the email ${email}.`;
  return `${email} was not pinned. Try again.`;
};

const PinnedAccount = ({
  pin,
  off,
  onUnpin,
}: { pin: AdminPin; off: boolean; onUnpin: () => void }) => (
  <li>
    <div className={styles.facts}>
      <p>{pin.email}</p>
      <p className={parts.note}>
        {`${pin.enabled ? "On" : "Off"}, by ${pin.created_by_email ?? "a removed account"}, ${dayOf(pin.created_at)}`}
      </p>
    </div>
    <AdminButton
      kind="link"
      off={off}
      aria-label={`Unpin ${pin.email}`}
      onClick={onUnpin}
    >
      Unpin
    </AdminButton>
  </li>
);

const Pins = ({ flag, attempt }: FlagProps) => {
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [email, setEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const pins = useQuery({
    queryKey: [...FLAGS_KEY, flag.key, "pins"],
    queryFn: () => getPins(flag.key),
  });
  const written = email.trim();
  const off = saving || !written;

  const change = async (...change: Parameters<Attempt>) => {
    setSaving(true);
    const saved = await attempt(...change);
    if (saved) await queryClient.invalidateQueries({ queryKey: FLAGS_KEY });
    setSaving(false);
    return saved;
  };

  const pin = async (enabled: boolean) => {
    const saved = await change(() => pinAccount(flag.key, written, enabled), {
      done: `${written} was pinned ${enabled ? "on" : "off"}.`,
      failed: notPinned(written),
    });
    if (saved) setEmail("");
  };

  const unpin = async ({ user_id, email }: AdminPin) => {
    const saved = await change(() => unpinAccount(flag.key, user_id), {
      done: `${email} was unpinned.`,
      failed: `${email} is still pinned. Try again.`,
    });
    if (saved) heading.current?.focus();
  };

  return (
    <>
      <h3 ref={heading} tabIndex={-1}>
        Pinned accounts
        <span>{`${flag.pinned_on} on, ${flag.pinned_off} off`}</span>
      </h3>
      <Listing
        what="the pinned accounts"
        empty="No accounts pinned."
        items={pins.data}
        failed={pins.isError}
        onRetry={() => pins.refetch()}
      >
        {(pinned) => (
          <ul className={styles.pins}>
            {pinned.map((one) => (
              <PinnedAccount
                key={one.user_id}
                pin={one}
                off={saving}
                onUnpin={() => unpin(one)}
              />
            ))}
          </ul>
        )}
      </Listing>
      <div className={parts.inline}>
        <Field label="Account email">
          <input
            type="email"
            autoComplete="off"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <div className={parts.pair}>
          <AdminButton off={off} onClick={() => pin(true)}>
            Pin On
          </AdminButton>
          <AdminButton off={off} onClick={() => pin(false)}>
            Pin Off
          </AdminButton>
        </div>
      </div>
    </>
  );
};

const Narrowing = ({
  flag,
  rollout,
  onClose,
  onConfirm,
}: {
  flag: AdminFlag;
  rollout: number;
  onClose: () => void;
  onConfirm: () => void;
}) => (
  <Question
    title={`Lower ${flag.key} from ${flag.rollout}% to ${rollout}%?`}
    onClose={onClose}
    answers={
      <>
        <AdminButton onClick={onClose}>Cancel</AdminButton>
        <AdminButton kind="main" onClick={onConfirm}>
          Lower Rollout
        </AdminButton>
      </>
    }
  >
    <p>This turns the feature off for accounts that have it now.</p>
  </Question>
);

const Flag = ({ flag, attempt }: FlagProps) => {
  const queryClient = useQueryClient();
  const id = useId();
  const rolloutField = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [rollout, setRollout] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const [notRollout, setNotRollout] = useState(false);
  const [narrowed, setNarrowed] = useState<number | null>(null);
  const writtenRollout = rollout ?? String(flag.rollout);
  const writtenDescription = description ?? flag.description;

  const change = async (...change: Parameters<Attempt>) => {
    setSaving(true);
    const saved = await attempt(...change);
    if (saved) await queryClient.invalidateQueries({ queryKey: FLAGS_KEY });
    setSaving(false);
    return saved;
  };

  const save = (changes: FlagChanges) =>
    change(() => updateFlag(flag.key, changes), {
      done: `${flag.key} was saved.`,
      failed: `${flag.key} was not saved. Try again.`,
    });

  const saveRollout = async (rollout: number) => {
    setNarrowed(null);
    if (await save({ rollout })) setRollout(null);
  };

  const askRollout = (event: FormEvent) => {
    event.preventDefault();
    const action = rolloutAction(flag.rollout, writtenRollout);
    setNotRollout(action.type === "refuse");
    if (action.type === "refuse") rolloutField.current?.focus();
    else if (action.type === "confirm") setNarrowed(action.rollout);
    else saveRollout(action.rollout);
  };

  const saveDescription = async (event: FormEvent) => {
    event.preventDefault();
    if (await save({ description: writtenDescription })) setDescription(null);
  };

  const remove = async () => {
    const removed = await change(() => deleteFlag(flag.key), {
      done: `${flag.key} was deleted.`,
      failed: `${flag.key} was not deleted. Try again.`,
    });
    if (removed) focusSection();
  };

  return (
    <section className={styles.flag} aria-labelledby={id}>
      <h2 id={id}>{flag.key}</h2>
      <p className={parts.note}>
        {`Last change by ${flag.updated_by_email ?? "the system"}, ${when(flag.updated_at)}`}
      </p>
      {flag.declared ? null : (
        <div className={styles.unused}>
          <p>Nothing uses this flag any more.</p>
          <AdminButton kind="danger" off={saving} onClick={remove}>
            Delete Flag
          </AdminButton>
        </div>
      )}
      <AdminSwitch
        label="On for everyone"
        on={flag.enabled}
        onChange={(enabled) => saving || save({ enabled })}
      />
      <form className={parts.inline} noValidate onSubmit={askRollout}>
        <Field
          label="Rollout, in %"
          className={styles.rollout}
          error={notRollout ? "Write a whole number from 0 to 100." : null}
        >
          <input
            ref={rolloutField}
            inputMode="numeric"
            autoComplete="off"
            value={writtenRollout}
            onChange={(event) => {
              setRollout(event.target.value);
              setNotRollout(false);
            }}
          />
        </Field>
        <AdminButton
          type="submit"
          off={saving || writtenRollout === String(flag.rollout)}
        >
          Save Rollout
        </AdminButton>
      </form>
      <form className={parts.inline} noValidate onSubmit={saveDescription}>
        <Field label="Description">
          <input
            autoComplete="off"
            value={writtenDescription}
            onChange={(event) => setDescription(event.target.value)}
          />
        </Field>
        <AdminButton
          type="submit"
          off={saving || writtenDescription === flag.description}
        >
          Save Description
        </AdminButton>
      </form>
      <Pins flag={flag} attempt={attempt} />
      {narrowed === null ? null : (
        <Narrowing
          flag={flag}
          rollout={narrowed}
          onClose={() => setNarrowed(null)}
          onConfirm={() => saveRollout(narrowed)}
        />
      )}
    </section>
  );
};

export const FeatureFlags = () => {
  const { attempt, ...told } = useOutcome();
  const flags = useQuery({ queryKey: FLAGS_KEY, queryFn: getFlags });

  return (
    <SectionPage title={nameOf("feature-flags")}>
      <div className={parts.narrow}>
        <FollowedOutcome {...told} />
        <Listing
          what="the flags"
          empty="No flags yet."
          items={flags.data}
          failed={flags.isError}
          onRetry={() => flags.refetch()}
        >
          {(all) =>
            all.map((flag) => (
              <Flag key={flag.key} flag={flag} attempt={attempt} />
            ))
          }
        </Listing>
      </div>
    </SectionPage>
  );
};
