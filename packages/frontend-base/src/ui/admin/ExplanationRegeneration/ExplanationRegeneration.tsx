"use client";

import { api } from "backend-api";
import { type ChangeEvent, type FormEvent, useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { Field } from "../frame/Field";
import { FollowedOutcome, refusedOr, useOutcome } from "../frame/Outcome";
import { SectionPage } from "../frame/SectionPage";
import parts from "../frame/parts.module.css";
import { nameOf } from "../frame/sections";

const VERSIONS = { NASB1995: "NASB 1995", ESV: "ESV", NIV: "NIV", KJV: "KJV" };
const TYPES = {
  summary: "Summary",
  detailed: "Detailed",
  verse_by_verse: "Verse by Verse",
};
const NOTHING_CHOSEN = {
  version: "NASB1995" as keyof typeof VERSIONS,
  type: "summary" as keyof typeof TYPES,
  book: "",
  chapter: "",
};

const optionsOf = (names: Record<string, string>) =>
  Object.entries(names).map(([value, name]) => (
    <option key={value} value={value}>
      {name}
    </option>
  ));

export const ExplanationRegeneration = () => {
  const { attempt, ...told } = useOutcome();
  const [chosen, setChosen] = useState(NOTHING_CHOSEN);
  const [asking, setAsking] = useState(false);
  const ready = !asking && chosen.book !== "" && chosen.chapter !== "";

  const field = (name: keyof typeof chosen) => ({
    value: chosen[name],
    onChange: ({ target }: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setChosen((before) => ({ ...before, [name]: target.value })),
  });

  const ask = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    const { version, type, book, chapter } = chosen;
    const what = `${TYPES[type]} for book ${book}, chapter ${chapter}`;
    setAsking(true);
    const asked = await attempt(
      () =>
        api.admin.explanation.regenerate.post({
          bookId: Number(book),
          chapterNumber: Number(chapter),
          explanationType: type,
          bibleVersion: version,
        }),
      {
        done: `A new ${what} was asked for.`,
        failed: (error) =>
          (error as { status?: number }).status === 404
            ? `There is no ${what} in ${VERSIONS[version]} to replace.`
            : refusedOr(
                "Nothing was asked for. Try again.",
                `We couldn’t confirm that a new ${what} was asked for. Look at it in Explanations in a few minutes before you try again.`,
              )(error),
      },
    );
    setAsking(false);
    if (asked) setChosen(NOTHING_CHOSEN);
  };

  return (
    <SectionPage title={nameOf("regeneration")}>
      <form className={`${parts.narrow} ${parts.form}`} onSubmit={ask}>
        <FollowedOutcome {...told} />
        <Field label="Bible Version">
          <select {...field("version")}>{optionsOf(VERSIONS)}</select>
        </Field>
        <Field label="Explanation Type">
          <select {...field("type")}>{optionsOf(TYPES)}</select>
        </Field>
        <Field label="Book ID">
          <input type="number" {...field("book")} />
        </Field>
        <Field label="Chapter ID">
          <input type="number" {...field("chapter")} />
        </Field>
        <AdminButton type="submit" kind="main" off={!ready}>
          Regenerate Explanation
        </AdminButton>
      </form>
    </SectionPage>
  );
};
