import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { Listing } from "../frame/Listing";
import { Question } from "../frame/Question";
import { when } from "../frame/dates";
import { BigMessage } from "./BigMessage";
import { first } from "./copy";
import styles from "./moderation.module.css";
import {
  KEYS,
  type Restricted,
  TRY_AGAIN_SOON,
  letCommentAgain,
  readRestricted,
  showAgain,
  whyNotSaved,
} from "./moderationApi";

type RestrictedPerson = Restricted["hidden"][number] & { reason?: string };

interface Lift {
  heading: string;
  by: string;
  label: string;
  buttonName: (name: string) => string;
  ask: (name: string) => string;
  effect: (name: string) => string;
  done: (name: string) => string;
  act: (personId: string) => Promise<unknown>;
}

const LIFTS: Record<keyof Restricted, Lift> = {
  stopped: {
    heading: "Can’t comment",
    by: "Stopped",
    label: "Let Comment Again",
    buttonName: (name) => `Let ${name} comment again`,
    ask: (name) => `Let ${name} comment again?`,
    effect: (name) =>
      `${name} can comment again. The next comment is checked like anyone’s.`,
    done: (name) => `${name} can comment again.`,
    act: letCommentAgain,
  },
  hidden: {
    heading: "Name and picture hidden",
    by: "Hidden",
    label: "Show Again",
    buttonName: (name) => `Show ${name} again`,
    ask: (name) => `Show ${name}’s name and picture again?`,
    effect: (name) => `Other readers see ${name}’s name and picture again.`,
    done: (name) => `Other readers see ${name}’s name again.`,
    act: showAgain,
  },
};

function Ask({
  person,
  lift,
  onClose,
  onDone,
}: {
  person: RestrictedPerson["person"];
  lift: Lift;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const name = first(person.name) || person.email;
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setFailed(null);
    try {
      await lift.act(person.id);
    } catch (error) {
      setFailed(whyNotSaved(error));
      setSaving(false);
      return;
    }
    await onDone();
  };

  return (
    <Question
      title={lift.ask(name)}
      onClose={onClose}
      stacked
      saving={saving}
      answers={
        <>
          <AdminButton kind="main" off={saving} onClick={save}>
            {lift.label}
          </AdminButton>
          <AdminButton off={saving} onClick={onClose}>
            Cancel
          </AdminButton>
        </>
      }
    >
      <p>{lift.effect(name)}</p>
      <div role="alert">
        {failed ? <p className={styles.error}>{failed}</p> : null}
      </div>
    </Question>
  );
}

function Group({
  lift,
  people,
  onAsk,
}: {
  lift: Lift;
  people: RestrictedPerson[];
  onAsk: (person: RestrictedPerson["person"]) => void;
}) {
  if (!people.length) return null;
  return (
    <section className={styles.group} aria-label={lift.heading}>
      <h2>{lift.heading}</h2>
      <ul>
        {people.map(({ person, by, at, about_you, reason }) => (
          <li key={person.id} className={styles.person}>
            <div>
              <p className={styles.who}>{person.name}</p>
              <p className={styles.note}>{person.email}</p>
              <p className={styles.note}>
                {lift.by} by {by ?? "someone who left the team"}, {when(at)}
              </p>
              {reason ? <p className={styles.reason}>{reason}</p> : null}
            </div>
            {about_you ? (
              <p className={styles.note}>
                Someone else on the team decides about you.
              </p>
            ) : (
              <AdminButton
                data-lift
                aria-label={lift.buttonName(person.name)}
                onClick={() => onAsk(person)}
              >
                {lift.label}
              </AdminButton>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RestrictedPeople({ say }: { say: (toast: string) => void }) {
  const client = useQueryClient();
  const { data, isError, refetch } = useQuery({
    queryKey: KEYS.restricted,
    queryFn: readRestricted,
    ...TRY_AGAIN_SOON,
  });
  const [asking, setAsking] = useState<{
    lift: Lift;
    person: RestrictedPerson["person"];
  } | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const lifted = useRef(false);

  useEffect(() => {
    if (!lifted.current || asking) return;
    lifted.current = false;
    const next =
      page.current?.querySelector<HTMLElement>("[data-lift]") ??
      page.current?.querySelector("h2");
    next?.focus();
  });

  const done = async () => {
    if (!asking) return;
    const { lift, person } = asking;
    await client.invalidateQueries({ queryKey: KEYS.restricted });
    lifted.current = true;
    setAsking(null);
    say(lift.done(first(person.name) || person.email));
  };

  const groups = (Object.keys(LIFTS) as (keyof Restricted)[]).map((key) => ({
    key,
    lift: LIFTS[key],
    people: data?.[key] ?? [],
  }));

  return (
    <div ref={page} className={styles.restricted}>
      <Listing
        what="the restricted people"
        items={data && groups.filter(({ people }) => people.length)}
        failed={isError && !data}
        onRetry={refetch}
        empty={<BigMessage icon="done" title="Nobody is stopped or hidden" />}
      >
        {(some) =>
          some.map(({ key, ...group }) => (
            <Group
              key={key}
              {...group}
              onAsk={(person) => setAsking({ lift: group.lift, person })}
            />
          ))
        }
      </Listing>
      {asking ? (
        <Ask {...asking} onClose={() => setAsking(null)} onDone={done} />
      ) : null}
    </div>
  );
}
