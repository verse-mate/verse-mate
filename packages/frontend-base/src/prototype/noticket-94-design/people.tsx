import { type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { type Person, allow, say, useRestricted } from "./api";
import { Dialog } from "./confirm";
import { first, when } from "./copy";
import { Message, ModerationPage } from "./moderation";

type Question = { name: string; what: "comment" | "show" };

function Ask({
  question: { name, what },
  onClose,
  onDone,
}: { question: Question; onClose: () => void; onDone: () => void }) {
  const who = first(name);
  const comment = what === "comment";
  return (
    <Dialog
      title={
        comment
          ? `Let ${who} comment again?`
          : `Show ${who}’s name and picture again?`
      }
      onClose={onClose}
    >
      <p>
        {comment
          ? `${who} can comment again. The next comment is checked like anyone’s.`
          : `Other readers see ${who}’s name and picture again.`}
      </p>
      <div className="adm-buttons stacked">
        <button
          type="button"
          className="adm-button main"
          onClick={() => {
            allow(name);
            say(
              comment
                ? `${who} can comment again.`
                : `Other readers see ${who}’s name again.`,
            );
            onDone();
          }}
        >
          {comment ? "Let Comment Again" : "Show Again"}
        </button>
        <button type="button" className="adm-button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

function PersonRow({
  person,
  note,
  reason,
  action,
}: { person: Person; note: string; reason?: string; action: ReactNode }) {
  return (
    <li className="adm-person">
      <div className="grow">
        <p className="who">{person.name}</p>
        <p className="adm-label">{person.email}</p>
        <p className="adm-label">{note}</p>
        {reason ? <p className="reason">{reason}</p> : null}
      </div>
      {action}
    </li>
  );
}

export function RestrictedPeople({ asked }: { asked?: Question }) {
  const { data, stopped, hidden } = useRestricted();
  const [question, setQuestion] = useState(asked);
  return (
    <ModerationPage place="Restricted People">
      {data && !stopped.length && !hidden.length ? (
        <Message icon="done" title="Nobody is stopped or hidden" />
      ) : null}
      {stopped.length ? (
        <section className="adm-section" aria-labelledby="stopped">
          <h2 id="stopped">Can’t comment</h2>
          <ul>
            {stopped.map(({ person, by, at, reason }) => (
              <PersonRow
                key={person.email}
                person={person}
                note={`Stopped by ${by}, ${when(at)}`}
                reason={reason}
                action={
                  <button
                    type="button"
                    className="adm-button"
                    aria-label={`Let ${person.name} comment again`}
                    onClick={() =>
                      setQuestion({ name: person.name, what: "comment" })
                    }
                  >
                    Let Comment Again
                  </button>
                }
              />
            ))}
          </ul>
        </section>
      ) : null}
      {hidden.length ? (
        <section className="adm-section" aria-labelledby="hidden">
          <h2 id="hidden">Name and picture hidden</h2>
          <ul>
            {hidden.map(({ person, by, at }) => (
              <PersonRow
                key={person.email}
                person={person}
                note={`Hidden by ${by}, ${when(at)}`}
                action={
                  <button
                    type="button"
                    className="adm-button"
                    aria-label={`Show ${person.name} again`}
                    onClick={() =>
                      setQuestion({ name: person.name, what: "show" })
                    }
                  >
                    Show Again
                  </button>
                }
              />
            ))}
          </ul>
        </section>
      ) : null}
      {question ? (
        <Ask
          question={question}
          onClose={() => setQuestion(undefined)}
          onDone={() => {
            flushSync(() => setQuestion(undefined));
            document
              .querySelector<HTMLElement>(
                "#main .adm-person button, #main .adm-message h2",
              )
              ?.focus();
          }}
        />
      ) : null}
    </ModerationPage>
  );
}
