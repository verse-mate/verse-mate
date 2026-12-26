"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../Button/Button";
import styles from "./FeatureFlags.module.css";
import {
  type AdminFlag,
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

type Notice = { type: "success" | "error"; text: string } | null;

const when = (iso: string) => new Date(iso).toLocaleString();

const Pins = ({
  flagKey,
  onNotice,
}: {
  flagKey: string;
  onNotice: (notice: Notice) => void;
}) => {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const pins = useQuery({
    queryKey: [...FLAGS_KEY, flagKey, "pins"],
    queryFn: () => getPins(flagKey),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: FLAGS_KEY });
  };

  const pin = useMutation({
    mutationFn: (enabled: boolean) => pinAccount(flagKey, email, enabled),
    onSuccess: () => {
      setEmail("");
      refresh();
      onNotice({ type: "success", text: "Pin saved." });
    },
    onError: (e: Error) => onNotice({ type: "error", text: e.message }),
  });

  const unpin = useMutation({
    mutationFn: (userId: string) => unpinAccount(flagKey, userId),
    onSuccess: refresh,
    onError: (e: Error) => onNotice({ type: "error", text: e.message }),
  });

  return (
    <div className={styles.pins}>
      <strong>Pinned accounts</strong>
      <div className={styles.row}>
        <input
          className={`${styles.input} ${styles.wide}`}
          type="email"
          value={email}
          placeholder="account email"
          aria-label={`Email to pin on ${flagKey}`}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Button
          variant="contained"
          disabled={!email.trim() || pin.isPending}
          onClick={() => pin.mutate(true)}
        >
          Pin on
        </Button>
        <Button
          variant="outlined"
          disabled={!email.trim() || pin.isPending}
          onClick={() => pin.mutate(false)}
        >
          Pin off
        </Button>
      </div>
      {pins.data?.length === 0 && (
        <span className={styles.meta}>No accounts pinned.</span>
      )}
      {pins.data?.map((p) => (
        <div className={styles.pin} key={p.user_id}>
          <span>{p.email}</span>
          <span className={p.enabled ? styles.pinOn : styles.pinOff}>
            {p.enabled ? "on" : "off"}
          </span>
          <span className={styles.meta}>
            {p.created_by_email ?? "a removed account"}, {when(p.created_at)}
          </span>
          <Button
            variant="outlined"
            disabled={unpin.isPending}
            onClick={() => unpin.mutate(p.user_id)}
          >
            Unpin
          </Button>
        </div>
      ))}
    </div>
  );
};

const FlagCard = ({
  flag,
  onNotice,
}: {
  flag: AdminFlag;
  onNotice: (notice: Notice) => void;
}) => {
  const queryClient = useQueryClient();
  const [rollout, setRollout] = useState(String(flag.rollout));
  const [description, setDescription] = useState(flag.description);

  const done = (text: string) => {
    queryClient.invalidateQueries({ queryKey: FLAGS_KEY });
    onNotice({ type: "success", text });
  };

  const update = useMutation({
    mutationFn: (changes: FlagChanges) => updateFlag(flag.key, changes),
    onSuccess: () => done(`${flag.key} saved.`),
    onError: (e: Error) => onNotice({ type: "error", text: e.message }),
  });

  const remove = useMutation({
    mutationFn: () => deleteFlag(flag.key),
    onSuccess: () => done(`${flag.key} deleted.`),
    onError: (e: Error) => onNotice({ type: "error", text: e.message }),
  });

  const saveRollout = () => {
    const action = rolloutAction(flag.rollout, rollout);
    if (action.type === "refuse") {
      onNotice({
        type: "error",
        text: "Rollout must be a whole number from 0 to 100.",
      });
      return;
    }
    if (
      action.type === "confirm" &&
      !window.confirm(
        `Lowering ${flag.key} from ${flag.rollout}% to ${action.rollout}% turns the feature off for accounts that have it now. Continue?`,
      )
    )
      return;
    update.mutate({ rollout: action.rollout });
  };

  return (
    <section className={styles.flag}>
      <div className={styles.flagHeader}>
        <span className={styles.key}>{flag.key}</span>
        {!flag.declared && (
          <span className={styles.unused}>no longer used</span>
        )}
        <label>
          <input
            type="checkbox"
            checked={flag.enabled}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ enabled: e.target.checked })}
          />{" "}
          On for everyone
        </label>
      </div>
      <div className={styles.row}>
        <label>
          Rollout %{" "}
          <input
            className={`${styles.input} ${styles.rolloutInput}`}
            inputMode="numeric"
            value={rollout}
            onChange={(e) => setRollout(e.target.value)}
          />
        </label>
        <Button
          variant="outlined"
          disabled={update.isPending}
          onClick={saveRollout}
        >
          Save rollout
        </Button>
        <span className={styles.meta}>
          {flag.pinned_on} pinned on, {flag.pinned_off} pinned off
        </span>
      </div>
      <div className={styles.row}>
        <input
          className={`${styles.input} ${styles.wide}`}
          value={description}
          aria-label={`Description of ${flag.key}`}
          onChange={(e) => setDescription(e.target.value)}
        />
        <Button
          variant="outlined"
          disabled={description === flag.description || update.isPending}
          onClick={() => update.mutate({ description })}
        >
          Save description
        </Button>
      </div>
      <span className={styles.meta}>
        Last change: {flag.updated_by_email ?? "system"},{" "}
        {when(flag.updated_at)}
      </span>
      <Pins flagKey={flag.key} onNotice={onNotice} />
      {!flag.declared && (
        <div className={styles.row}>
          <Button
            variant="outlined"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            Delete
          </Button>
        </div>
      )}
    </section>
  );
};

export const FeatureFlags = () => {
  const [notice, setNotice] = useState<Notice>(null);
  const flags = useQuery({ queryKey: FLAGS_KEY, queryFn: getFlags });

  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const show = (next: Notice) => {
    clearTimeout(timer.current);
    setNotice(next);
    timer.current = setTimeout(
      () => setNotice(null),
      next?.type === "error" ? 6000 : 4000,
    );
  };

  return (
    <div className={styles.container}>
      <h2>Feature flags</h2>
      {notice && (
        <div
          className={`${styles.message} ${
            notice.type === "success"
              ? styles.messageSuccess
              : styles.messageError
          }`}
        >
          {notice.text}
        </div>
      )}
      {flags.isLoading && <span>Loading…</span>}
      {flags.error && (
        <div className={`${styles.message} ${styles.messageError}`}>
          {(flags.error as Error).message}
        </div>
      )}
      {flags.data?.map((flag) => (
        <FlagCard
          key={`${flag.key}:${flag.rollout}:${flag.description}`}
          flag={flag}
          onNotice={show}
        />
      ))}
    </div>
  );
};
