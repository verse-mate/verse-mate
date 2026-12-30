"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useRef, useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { AdminSwitch } from "../frame/AdminSwitch";
import { Field } from "../frame/Field";
import { Listing } from "../frame/Listing";
import {
  type Attempt,
  FollowedOutcome,
  refusedOr,
  useOutcome,
} from "../frame/Outcome";
import { Question } from "../frame/Question";
import { SectionPage } from "../frame/SectionPage";
import { dayOf, when } from "../frame/dates";
import { focusSection, whileFocusStays } from "../frame/focus";
import parts from "../frame/parts.module.css";
import { nameOf } from "../frame/sections";
import { useChange } from "../frame/useChange";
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
const LONGEST_DESCRIPTION = 500;

interface FlagProps {
  id: string;
  flag: AdminFlag;
  attempt: Attempt;
}

const unsure = (what: string) =>
  `We couldn’t confirm that ${what}. Check it here before you try again.`;

const notPinned = (email: string, on: string) => (error: unknown) => {
  const { status } = error as { status?: number };
  if (status === 404) return `No account has the email ${email}.`;
  if (status === 409) return `More than one account has the email ${email}.`;
  return refusedOr(
    `${email} was not pinned. Try again.`,
    unsure(`${email} was pinned ${on}`),
  )(error);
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

const PinForm = ({
  about,
  saving,
  onPin,
}: {
  about: string;
  saving: boolean;
  onPin: (email: string, enabled: boolean) => Promise<boolean>;
}) => {
  const [email, setEmail] = useState("");
  const written = email.trim();
  const off = saving || !written;

  const pin = async (enabled: boolean) => {
    if (await onPin(written, enabled))
      setEmail((now) => (now.trim() === written ? "" : now));
  };

  return (
    <div className={parts.inline}>
      <Field label="Account email" about={about}>
        <input
          type="email"
          autoComplete="off"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </Field>
      <div className={parts.pair}>
        <AdminButton
          off={off}
          aria-describedby={about}
          onClick={() => pin(true)}
        >
          Pin On
        </AdminButton>
        <AdminButton
          off={off}
          aria-describedby={about}
          onClick={() => pin(false)}
        >
          Pin Off
        </AdminButton>
      </div>
    </div>
  );
};

const Pins = ({ id, flag, attempt }: FlagProps) => {
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const queryKey = [...FLAGS_KEY, flag.key, "pins"];
  const pins = useQuery({ queryKey, queryFn: () => getPins(flag.key) });
  const { saving, change } = useChange<AdminPin[]>(attempt, queryKey);

  const andCount = async (saved: Promise<boolean>) => {
    const was = await saved;
    queryClient.invalidateQueries({ queryKey: FLAGS_KEY, exact: true });
    return was;
  };

  const pin = (email: string, enabled: boolean) => {
    const on = enabled ? "on" : "off";
    return andCount(
      change(() => pinAccount(flag.key, email, enabled), {
        done: `${email} was pinned ${on}.`,
        failed: notPinned(email, on),
      }),
    );
  };

  const unpin = async ({ user_id, email }: AdminPin) => {
    const ifFocusStays = whileFocusStays();
    const saved = await andCount(
      change(
        () => unpinAccount(flag.key, user_id),
        {
          done: `${email} was unpinned.`,
          failed: refusedOr(
            `${email} is still pinned. Try again.`,
            unsure(`${email} was unpinned`),
          ),
        },
        (known) => known.filter((one) => one.user_id !== user_id),
      ),
    );
    if (saved) ifFocusStays(() => heading.current?.focus());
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
        onRetry={pins.refetch}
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
      {flag.declared ? (
        <PinForm about={id} saving={saving} onPin={pin} />
      ) : null}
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

const Controls = ({ id, flag, attempt }: FlagProps) => {
  const rolloutField = useRef<HTMLInputElement>(null);
  const [rollout, setRollout] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const [notRollout, setNotRollout] = useState(false);
  const [narrowed, setNarrowed] = useState<number | null>(null);
  const { saving, change } = useChange<AdminFlag[]>(attempt, FLAGS_KEY);
  const writtenRollout = rollout ?? String(flag.rollout);
  const writtenDescription = description ?? flag.description;

  const save = (changes: FlagChanges) =>
    change(
      () => updateFlag(flag.key, changes),
      {
        done: `${flag.key} was saved.`,
        failed: refusedOr(
          `${flag.key} was not saved. Try again.`,
          unsure(`${flag.key} was saved`),
        ),
      },
      (flags) =>
        flags.map((one) =>
          one.key === flag.key ? { ...one, ...changes } : one,
        ),
    );

  const saveRollout = async (chosen: number) => {
    setNarrowed(null);
    if (await save({ rollout: chosen }))
      setRollout((now) => (now === rollout ? null : now));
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
    if (await save({ description: writtenDescription }))
      setDescription((now) => (now === description ? null : now));
  };

  return (
    <>
      <AdminSwitch
        label="On for everyone"
        effect="While this is on, everyone has the feature, except the accounts pinned off. While it is off, the rollout decides."
        about={id}
        on={flag.enabled}
        off={saving}
        onChange={(enabled) => save({ enabled })}
      />
      <form className={parts.inline} noValidate onSubmit={askRollout}>
        <Field
          label="Rollout, in %"
          about={id}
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
          aria-describedby={id}
          off={saving || writtenRollout === String(flag.rollout)}
        >
          Save Rollout
        </AdminButton>
      </form>
      <form className={parts.inline} noValidate onSubmit={saveDescription}>
        <Field label="Description" about={id}>
          <input
            autoComplete="off"
            maxLength={LONGEST_DESCRIPTION}
            value={writtenDescription}
            onChange={(event) => setDescription(event.target.value)}
          />
        </Field>
        <AdminButton
          type="submit"
          aria-describedby={id}
          off={saving || writtenDescription === flag.description}
        >
          Save Description
        </AdminButton>
      </form>
      {narrowed === null ? null : (
        <Narrowing
          flag={flag}
          rollout={narrowed}
          onClose={() => setNarrowed(null)}
          onConfirm={() => saveRollout(narrowed)}
        />
      )}
    </>
  );
};

const Unused = ({ flag, attempt }: Omit<FlagProps, "id">) => {
  const { saving, change } = useChange<AdminFlag[]>(attempt, FLAGS_KEY);

  const remove = async () => {
    const ifFocusStays = whileFocusStays();
    const removed = await change(
      () => deleteFlag(flag.key),
      {
        done: `${flag.key} was deleted.`,
        failed: refusedOr(
          `${flag.key} was not deleted. Try again.`,
          unsure(`${flag.key} was deleted`),
        ),
      },
      (flags) => flags.filter(({ key }) => key !== flag.key),
    );
    if (removed) ifFocusStays(focusSection);
  };

  return (
    <>
      <div className={styles.unused}>
        <p>Nothing uses this flag any more.</p>
        <AdminButton kind="danger" off={saving} onClick={remove}>
          Delete Flag
        </AdminButton>
      </div>
      <p>{flag.description}</p>
      <p>
        {flag.enabled
          ? "On for everyone."
          : `Off for everyone, with a rollout of ${flag.rollout}%.`}
      </p>
    </>
  );
};

const Flag = ({ flag, attempt }: Omit<FlagProps, "id">) => {
  const id = useId();

  return (
    <section className={styles.flag} aria-labelledby={id}>
      <h2 id={id}>{flag.key}</h2>
      <p className={parts.note}>
        {`Last change by ${flag.updated_by_email ?? "the system"}, ${when(flag.updated_at)}`}
      </p>
      {flag.declared ? (
        <Controls id={id} flag={flag} attempt={attempt} />
      ) : (
        <Unused flag={flag} attempt={attempt} />
      )}
      <Pins id={id} flag={flag} attempt={attempt} />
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
          onRetry={flags.refetch}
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
