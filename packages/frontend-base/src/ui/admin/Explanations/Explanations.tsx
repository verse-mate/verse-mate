"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { testaments } from "../../../utils/testaments";
import { AdminButton } from "../frame/AdminButton";
import { Field } from "../frame/Field";
import { Listing } from "../frame/Listing";
import {
  type Attempt,
  FollowedOutcome,
  refusedOr,
  useOutcome,
} from "../frame/Outcome";
import { Part } from "../frame/Part";
import { Question } from "../frame/Question";
import { SectionPage } from "../frame/SectionPage";
import { when } from "../frame/dates";
import parts from "../frame/parts.module.css";
import { nameOf } from "../frame/sections";
import { useChange } from "../frame/useChange";
import { counted } from "../frame/words";
import styles from "./Explanations.module.css";
import { ACTIONS, type Action, settingVersion } from "./actions";
import {
  type Explanation,
  type Language,
  PAGE,
  type Place,
  getExplanations,
  getLanguages,
  refreshLanguageStats,
} from "./explanationsAdminApi";

const LANGUAGES_KEY = ["admin-explanation-languages"];
const FIRST_LANGUAGE = "en-US";
const WHOLE_BIBLE = "The whole Bible";
const ALL = "all";

const chaptersOf = (book: string) =>
  Array.from(
    { length: testaments.find(({ n }) => n === book)?.c ?? 0 },
    (_, before) => before + 1,
  );

const statusOf = ({ is_active, created_by_admin }: Explanation) =>
  [is_active ? "Active" : "Inactive", created_by_admin ? "Default" : null]
    .filter(Boolean)
    .join(", ");

const placeFrom = (
  book: string,
  chapter: string,
  { language_code }: Language,
): Place => ({
  isBibleBatch: book === WHOLE_BIBLE,
  languageCode: language_code,
  ...(book === WHOLE_BIBLE ? {} : { bookName: book }),
  chapter: chapter === ALL ? ALL : Number(chapter),
});

const wordsFor = (book: string, chapter: string, { name }: Language) => {
  const part = chapter === ALL ? `All of ${book}` : `${book} ${chapter}`;
  return `${book === WHOLE_BIBLE ? WHOLE_BIBLE : part}, in ${name}`;
};

const Details = ({
  explanation,
  onClose,
}: { explanation: Explanation; onClose: () => void }) => (
  <Question
    wide
    title={`Explanation ${explanation.explanation_id}`}
    onClose={onClose}
    answers={<AdminButton onClick={onClose}>Close</AdminButton>}
  >
    <dl className={parts.facts}>
      <dt>Type</dt>
      <dd>{explanation.type}</dd>
      <dt>Version</dt>
      <dd>{explanation.version}</dd>
      <dt>Status</dt>
      <dd>{statusOf(explanation)}</dd>
      <dt>Created</dt>
      <dd>{when(explanation.created_at)}</dd>
    </dl>
    <p className={styles.text}>{explanation.explanation}</p>
  </Question>
);

interface ExplanationTableProps {
  explanations: Explanation[];
  onOpen: (explanation: Explanation) => void;
}

const ExplanationTable = ({ explanations, onOpen }: ExplanationTableProps) => (
  <div className={parts.scroller}>
    <table className={parts.table}>
      <thead>
        <tr>
          <th scope="col">ID</th>
          <th scope="col">Type</th>
          <th scope="col">Language</th>
          <th scope="col">Explanation</th>
          <th scope="col">Status</th>
          <th scope="col">Version</th>
          <th scope="col">Created</th>
        </tr>
      </thead>
      <tbody>
        {explanations.map((explanation) => (
          <tr key={explanation.explanation_id}>
            <td className={parts.number}>
              <AdminButton
                kind="link"
                className={styles.id}
                aria-label={`Explanation ${explanation.explanation_id}`}
                onClick={() => onOpen(explanation)}
              >
                {explanation.explanation_id}
              </AdminButton>
            </td>
            <td>{explanation.type}</td>
            <td className={parts.number}>{explanation.language_code}</td>
            <td className={styles.start}>{explanation.explanation}</td>
            <td className={parts.number}>{statusOf(explanation)}</td>
            <td className={parts.number}>{explanation.version}</td>
            <td className={parts.number}>{when(explanation.created_at)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const ExplanationList = ({ place, words }: { place: Place; words: string }) => {
  const [page, setPage] = useState(1);
  const [opened, setOpened] = useState<Explanation | null>(null);
  const list = useQuery({
    queryKey: ["admin-explanations", place, page],
    queryFn: () => getExplanations(place, page),
    placeholderData: keepPreviousData,
  });
  const pages = list.data ? Math.ceil(list.data.total / PAGE) : null;

  return (
    <Part
      title={words}
      beside={list.data ? counted(list.data.total, "explanation") : undefined}
    >
      {page > 1 || (pages ?? 1) > 1 ? (
        <nav aria-label="Pages" className={styles.pages}>
          <AdminButton off={page === 1} onClick={() => setPage(page - 1)}>
            Previous
          </AdminButton>
          <p aria-live="polite">
            {pages === null ? `Page ${page}` : `Page ${page} of ${pages}`}
          </p>
          <AdminButton
            off={pages === null || page >= pages}
            onClick={() => setPage(page + 1)}
          >
            Next
          </AdminButton>
        </nav>
      ) : null}
      <Listing
        what="the explanations"
        empty="There are no explanations here."
        items={list.data?.explanations}
        failed={list.isError}
        onRetry={list.refetch}
      >
        {(explanations) => (
          <ExplanationTable explanations={explanations} onOpen={setOpened} />
        )}
      </Listing>
      {opened ? (
        <Details explanation={opened} onClose={() => setOpened(null)} />
      ) : null}
    </Part>
  );
};

interface ActionsProps {
  place: Place | null;
  words: string;
  attempt: Attempt;
  onTried: () => void;
}

const Actions = ({ place, words, attempt, onTried }: ActionsProps) => {
  const [asking, setAsking] = useState<Action | null>(null);
  const [saving, setSaving] = useState(false);
  const [written, setWritten] = useState("");
  const version = Number(written);
  const off = saving || !place;
  const versionOff = off || !Number.isInteger(version) || version < 1;

  const act = async ({ send, done, failed }: Action, where: Place) => {
    setAsking(null);
    setSaving(true);
    await attempt(() => send(where), { done, failed });
    setSaving(false);
    onTried();
  };

  const askForVersion = (event: FormEvent) => {
    event.preventDefault();
    if (!versionOff) setAsking(settingVersion(version));
  };

  return (
    <Part title="Actions">
      <div className={parts.several}>
        {ACTIONS.map((action) => (
          <AdminButton
            key={action.name}
            kind={action.kind}
            off={off}
            onClick={() => setAsking(action)}
          >
            {action.name}
          </AdminButton>
        ))}
      </div>
      <form
        className={`${parts.inline} ${styles.version}`}
        onSubmit={askForVersion}
      >
        <Field label="Version">
          <input
            type="number"
            min={1}
            value={written}
            onChange={({ target }) => setWritten(target.value)}
          />
        </Field>
        <AdminButton type="submit" off={versionOff}>
          Set Active Version
        </AdminButton>
      </form>
      {asking && place ? (
        <Question
          title={asking.question}
          onClose={() => setAsking(null)}
          answers={
            <>
              <AdminButton onClick={() => setAsking(null)}>Cancel</AdminButton>
              <AdminButton
                kind={asking.kind ?? "main"}
                onClick={() => act(asking, place)}
              >
                {asking.answer}
              </AdminButton>
            </>
          }
        >
          <p>{words}.</p>
          <p>{asking.about}</p>
        </Question>
      ) : null}
    </Part>
  );
};

export const Explanations = () => {
  const { attempt, ...told } = useOutcome();
  const [book, setBook] = useState("");
  const [chapter, setChapter] = useState(ALL);
  const [chosen, setChosen] = useState(FIRST_LANGUAGE);
  const [tried, setTried] = useState(0);
  const languages = useQuery({
    queryKey: LANGUAGES_KEY,
    queryFn: getLanguages,
  });
  const { saving, change } = useChange(attempt, LANGUAGES_KEY);

  const language =
    languages.data?.find(({ language_code }) => language_code === chosen) ??
    languages.data?.find(({ language_code }) => /^en\b/.test(language_code)) ??
    languages.data?.[0];
  const place = book && language ? placeFrom(book, chapter, language) : null;
  const words = language ? wordsFor(book, chapter, language) : "";

  const refresh = () =>
    change(refreshLanguageStats, {
      done: "The language stats were refreshed.",
      failed: refusedOr(
        "The language stats were not refreshed. Try again.",
        "We couldn’t confirm that the language stats were refreshed. Try again.",
      ),
    });

  return (
    <SectionPage title={nameOf("explanations")}>
      <FollowedOutcome {...told} />
      <Part title="Which Explanations">
        <Listing
          what="the languages"
          empty="No language has explanations yet."
          items={languages.data}
          failed={languages.isError}
          onRetry={languages.refetch}
        >
          {(all) => (
            <div className={`${parts.numbers} ${parts.narrow}`}>
              <Field label="Book">
                <select
                  value={book}
                  onChange={({ target }) => {
                    setBook(target.value);
                    setChapter(ALL);
                  }}
                >
                  <option value="" disabled>
                    Choose a book
                  </option>
                  <option>{WHOLE_BIBLE}</option>
                  {testaments.map(({ b, n }) => (
                    <option key={b}>{n}</option>
                  ))}
                </select>
              </Field>
              <Field label="Chapter">
                <select
                  value={chapter}
                  onChange={({ target }) => setChapter(target.value)}
                >
                  <option value={ALL}>All Chapters</option>
                  {chaptersOf(book).map((number) => (
                    <option key={number} value={number}>
                      Chapter {number}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Language">
                <select
                  value={language?.language_code}
                  onChange={({ target }) => setChosen(target.value)}
                >
                  {all.map(({ language_code, name, native_name }) => (
                    <option key={language_code} value={language_code}>
                      {name} ({native_name})
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
        </Listing>
        {book ? null : (
          <p className={parts.note}>Choose a book, or the whole Bible.</p>
        )}
        <div className={parts.several}>
          <AdminButton off={saving} onClick={refresh}>
            Refresh Language Stats
          </AdminButton>
        </div>
      </Part>
      <Actions
        place={place}
        words={words}
        attempt={attempt}
        onTried={() => setTried(tried + 1)}
      />
      {place ? (
        <ExplanationList
          key={`${words} ${tried}`}
          place={place}
          words={words}
        />
      ) : null}
    </SectionPage>
  );
};
