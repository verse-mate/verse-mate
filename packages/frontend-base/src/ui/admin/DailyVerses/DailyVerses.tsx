"use client";

import { useQuery } from "@tanstack/react-query";
import { type ChangeEvent, type FormEvent, useRef, useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { AdminSwitch } from "../frame/AdminSwitch";
import { Check } from "../frame/Check";
import { Field } from "../frame/Field";
import { Listing } from "../frame/Listing";
import {
  type Attempt,
  FollowedOutcome,
  Message,
  refusedOr,
  useOutcome,
} from "../frame/Outcome";
import { Part } from "../frame/Part";
import { Question } from "../frame/Question";
import { SectionPage } from "../frame/SectionPage";
import { WideTable } from "../frame/WideTable";
import { calendarDay } from "../frame/dates";
import parts from "../frame/parts.module.css";
import { nameOf } from "../frame/sections";
import { useChange } from "../frame/useChange";
import { useWriting } from "../frame/useWriting";
import {
  type DailyVerse,
  type DailyVerseInput,
  createDailyVerse,
  createDailyVerseTag,
  deleteDailyVerse,
  getDailyVerseHistory,
  getDailyVerseTags,
  getDailyVerses,
  updateDailyVerse,
} from "./dailyVersesAdminApi";

const VERSES_KEY = ["admin-daily-verses"];
const TAGS_KEY = ["admin-daily-verse-tags"];
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const NEW_VERSE = {
  book: "1",
  chapter: "1",
  start: "1",
  end: "",
  note: "",
  active: true,
  tags: [] as string[],
};
const NEW_TAG = { slug: "", label: "" };

type WrittenVerse = typeof NEW_VERSE;

type Reference = Pick<
  DailyVerse,
  "book_id" | "chapter_number" | "verse_start" | "verse_end"
>;

const referenceOf = (verse: Reference) =>
  `${verse.book_id}:${verse.chapter_number}:${verse.verse_start}${
    verse.verse_end ? `-${verse.verse_end}` : ""
  }`;

const writtenFrom = (verse: DailyVerse): WrittenVerse => ({
  book: String(verse.book_id),
  chapter: String(verse.chapter_number),
  start: String(verse.verse_start),
  end: String(verse.verse_end ?? ""),
  note: verse.note ?? "",
  active: verse.is_active,
  tags: verse.tags.map(({ id }) => id),
});

const inputFrom = (written: WrittenVerse): DailyVerseInput => ({
  book_id: Number(written.book),
  chapter_number: Number(written.chapter),
  verse_start: Number(written.start),
  verse_end: written.end === "" ? null : Number(written.end),
  note: written.note.trim() === "" ? null : written.note,
  is_active: written.active,
  tag_ids: written.tags,
});

const unsure = (what: string) =>
  `We couldn’t confirm that ${what}. Check it here before you try again.`;

const useTags = () =>
  useQuery({ queryKey: TAGS_KEY, queryFn: getDailyVerseTags });

const TagChoices = ({
  chosen,
  off,
  onChange,
}: {
  chosen: string[];
  off: boolean;
  onChange: (chosen: string[]) => void;
}) => {
  const tags = useTags();
  const missing = tags.isError
    ? "The tags did not load. Try again under Manage Tags."
    : tags.data
      ? "No tags yet. Add one under Manage Tags."
      : "Loading the tags.";

  return (
    <fieldset className={parts.choices}>
      <legend>Tags</legend>
      {tags.data?.length ? (
        tags.data.map(({ id, label }) => (
          <Check
            key={id}
            label={label}
            on={chosen.includes(id)}
            off={off}
            onChange={(on) =>
              onChange(
                on ? [...chosen, id] : chosen.filter((one) => one !== id),
              )
            }
          />
        ))
      ) : (
        <p className={parts.note}>{missing}</p>
      )}
    </fieldset>
  );
};

interface VerseFormProps {
  editing: DailyVerse | null;
  attempt: Attempt;
  onDone: () => void;
}

const VerseForm = ({ editing, attempt, onDone }: VerseFormProps) => {
  const {
    written,
    write: setWritten,
    stillShows,
  } = useWriting(editing ? writtenFrom(editing) : NEW_VERSE);
  const [endsBefore, setEndsBefore] = useState(false);
  const end = useRef<HTMLInputElement>(null);
  const { saving, change } = useChange(attempt, VERSES_KEY);
  const creating = saving && !editing;
  const ready =
    !saving && [written.book, written.chapter, written.start].every(Boolean);

  const write = (more: Partial<WrittenVerse>) => {
    if (creating) return;
    setWritten((before) => ({ ...before, ...more }));
    setEndsBefore(false);
  };

  const field = (name: "book" | "chapter" | "start" | "end" | "note") => ({
    value: written[name],
    readOnly: creating,
    onChange: ({
      target,
    }: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      write({ [name]: target.value }),
  });

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    const input = inputFrom(written);
    if (input.verse_end !== null && input.verse_end < input.verse_start) {
      setEndsBefore(true);
      end.current?.focus();
      return;
    }
    const reference = referenceOf(input);
    const done = editing ? "saved" : "added";
    const saved = await change(
      () =>
        editing ? updateDailyVerse(editing.id, input) : createDailyVerse(input),
      {
        done: `${reference} was ${done}.`,
        failed: (error) =>
          (error as { status?: number }).status === 400
            ? `There is no ${reference} in the NASB 1995. Check the book, the chapter and the verses.`
            : refusedOr(
                `${reference} was not ${done}. Try again.`,
                unsure(`${reference} was ${done}`),
              )(error),
      },
    );
    if (!saved || !stillShows(written)) return;
    setWritten(NEW_VERSE);
    onDone();
  };

  return (
    <form className={parts.form} onSubmit={save}>
      <div className={parts.numbers}>
        <Field label="Book ID (1 to 66)">
          <input type="number" min={1} max={66} {...field("book")} />
        </Field>
        <Field label="Chapter">
          <input type="number" min={1} {...field("chapter")} />
        </Field>
        <Field label="Verse start">
          <input type="number" min={1} {...field("start")} />
        </Field>
        <Field
          label="Verse end (optional)"
          error={endsBefore ? "This is before the first verse." : null}
        >
          <input ref={end} type="number" min={1} {...field("end")} />
        </Field>
      </div>
      <Field label="Note (optional)">
        <textarea rows={2} {...field("note")} />
      </Field>
      <TagChoices
        chosen={written.tags}
        off={creating}
        onChange={(tags) => write({ tags })}
      />
      <AdminSwitch
        label="Active"
        effect="Only an active verse can be the verse of a day."
        on={written.active}
        off={creating}
        onChange={(active) => write({ active })}
      />
      <div className={parts.pair}>
        <AdminButton type="submit" kind="main" off={!ready}>
          {editing ? "Save Verse" : "Add Verse"}
        </AdminButton>
        {editing ? <AdminButton onClick={onDone}>Cancel</AdminButton> : null}
      </div>
    </form>
  );
};

const TagForm = ({ taken, attempt }: { taken: string[]; attempt: Attempt }) => {
  const { written, write, stillShows } = useWriting(NEW_TAG);
  const [wrong, setWrong] = useState<string | null>(null);
  const slug = useRef<HTMLInputElement>(null);
  const { saving, change } = useChange(attempt, TAGS_KEY);
  const ready = !saving && written.slug !== "" && written.label.trim() !== "";

  const field = (name: keyof typeof written) => ({
    autoComplete: "off",
    value: written[name],
    onChange: ({ target }: ChangeEvent<HTMLInputElement>) => {
      write((before) => ({ ...before, [name]: target.value }));
      setWrong(null);
    },
  });

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    const tag = { slug: written.slug.trim(), label: written.label.trim() };
    const mistake = !SLUG.test(tag.slug)
      ? "Use small letters, numbers and hyphens."
      : taken.includes(tag.slug)
        ? "There is already a tag with this slug."
        : null;
    if (mistake) {
      setWrong(mistake);
      slug.current?.focus();
      return;
    }
    const added = await change(() => createDailyVerseTag(tag), {
      done: `The tag ${tag.label} was added.`,
      failed: refusedOr(
        `The tag ${tag.label} was not added. Try again.`,
        unsure(`the tag ${tag.label} was added`),
      ),
    });
    if (added && stillShows(written)) write(NEW_TAG);
  };

  return (
    <form className={parts.inline} onSubmit={add}>
      <Field label="Slug" hint="Such as lament." error={wrong}>
        <input ref={slug} autoCapitalize="none" {...field("slug")} />
      </Field>
      <Field label="Label" hint="Such as Lament.">
        <input {...field("label")} />
      </Field>
      <AdminButton type="submit" off={!ready}>
        Add Tag
      </AdminButton>
    </form>
  );
};

const Tags = ({ attempt }: { attempt: Attempt }) => {
  const tags = useTags();
  return (
    <Part title="Manage Tags">
      <Listing
        what="the tags"
        empty="No tags yet."
        items={tags.data}
        failed={tags.isError}
        onRetry={tags.refetch}
      >
        {(all) => (
          <p>{all.map(({ label, slug }) => `${label} (${slug})`).join(", ")}</p>
        )}
      </Listing>
      <TagForm
        taken={tags.data?.map(({ slug }) => slug) ?? []}
        attempt={attempt}
      />
    </Part>
  );
};

const Picks = () => {
  const history = useQuery({
    queryKey: ["admin-daily-verse-history"],
    queryFn: getDailyVerseHistory,
  });
  return (
    <Part title="Recent Picks">
      <Listing
        what="the recent picks"
        empty="No verse was picked yet."
        items={history.data}
        failed={history.isError}
        onRetry={history.refetch}
      >
        {(picks) => (
          <table className={parts.table}>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Reference</th>
              </tr>
            </thead>
            <tbody>
              {picks.map((pick) => (
                <tr key={pick.id}>
                  <td>{calendarDay(pick.pick_date)}</td>
                  <td className={parts.number}>{referenceOf(pick)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Listing>
    </Part>
  );
};

interface PoolProps {
  attempt: Attempt;
  onEdit: (verse: DailyVerse) => void;
}

const Pool = ({ attempt, onEdit }: PoolProps) => {
  const [leaving, setLeaving] = useState<DailyVerse | null>(null);
  const pool = useQuery({ queryKey: VERSES_KEY, queryFn: getDailyVerses });
  const { saving, change } = useChange(attempt, VERSES_KEY);

  const takeOut = (verse: DailyVerse) => {
    const reference = referenceOf(verse);
    setLeaving(null);
    change(() => deleteDailyVerse(verse.id), {
      done: `${reference} left the rotation.`,
      failed: refusedOr(
        `${reference} is still in the rotation. Try again.`,
        unsure(`${reference} left the rotation`),
      ),
    });
  };

  return (
    <Part
      title="Curated Pool"
      beside={pool.data ? pool.data.total.toLocaleString("en-US") : undefined}
    >
      <Listing
        what="the verses"
        empty="No verses yet."
        items={pool.data?.items}
        failed={pool.isError}
        onRetry={pool.refetch}
      >
        {(verses) => (
          <WideTable>
            <thead>
              <tr>
                <th scope="col">Reference</th>
                <th scope="col">Tags</th>
                <th scope="col">Active</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {verses.map((verse) => (
                <tr key={verse.id}>
                  <td className={parts.number}>{referenceOf(verse)}</td>
                  <td>{verse.tags.map(({ slug }) => slug).join(", ")}</td>
                  <td>{verse.is_active ? "Yes" : "No"}</td>
                  <td>
                    <div className={parts.actions}>
                      <AdminButton
                        kind="link"
                        aria-label={`Edit ${referenceOf(verse)}`}
                        onClick={() => onEdit(verse)}
                      >
                        Edit
                      </AdminButton>
                      <AdminButton
                        kind="link"
                        off={saving || !verse.is_active}
                        aria-label={`Delete ${referenceOf(verse)}`}
                        onClick={() => setLeaving(verse)}
                      >
                        Delete
                      </AdminButton>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </WideTable>
        )}
      </Listing>
      {leaving ? (
        <Question
          title={`Delete ${referenceOf(leaving)}?`}
          onClose={() => setLeaving(null)}
          answers={
            <>
              <AdminButton onClick={() => setLeaving(null)}>Cancel</AdminButton>
              <AdminButton kind="danger" onClick={() => takeOut(leaving)}>
                Delete
              </AdminButton>
            </>
          }
        >
          <p>
            It leaves the rotation and stays in this list. Edit it to make it
            active again.
          </p>
        </Question>
      ) : null}
    </Part>
  );
};

export const DailyVerses = () => {
  const { attempt, ...told } = useOutcome();
  const heading = useRef<HTMLHeadingElement>(null);
  const [editing, setEditing] = useState<DailyVerse | null>(null);

  const edit = (verse: DailyVerse | null) => {
    setEditing(verse);
    heading.current?.focus();
  };

  return (
    <SectionPage title={nameOf("daily-verses")}>
      <div className={parts.narrow}>
        <FollowedOutcome {...told} />
        <Message kind="notice">
          A change to today’s verse shows the next time a widget refreshes, so
          for a while some people still see the one from before.
        </Message>
        <Part
          heading={heading}
          title={editing ? `Edit ${referenceOf(editing)}` : "Add Verse"}
        >
          <VerseForm
            key={editing?.id}
            editing={editing}
            attempt={attempt}
            onDone={() => editing && edit(null)}
          />
        </Part>
        <Pool attempt={attempt} onEdit={edit} />
        <Tags attempt={attempt} />
        <Picks />
      </div>
    </SectionPage>
  );
};
