"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { AdminSwitch } from "../frame/AdminSwitch";
import { Field } from "../frame/Field";
import { Listing } from "../frame/Listing";
import { FollowedOutcome, refusedOr, useOutcome } from "../frame/Outcome";
import { Question } from "../frame/Question";
import { SectionPage } from "../frame/SectionPage";
import { when } from "../frame/dates";
import parts from "../frame/parts.module.css";
import { nameOf as sectionName } from "../frame/sections";
import { useChange } from "../frame/useChange";
import styles from "./AudioManagement.module.css";
import {
  type AudioFilters,
  type AudioList,
  type ExplanationAudio,
  type WhichAudios,
  deleteAudio,
  getAudios,
  regenerateAudios,
} from "./audioAdminApi";

const STATUS = {
  current: "Current",
  stale: "Stale",
  missing: "Missing",
  failed: "Failed",
};

const NOTHING = "None";

const counted = (count: number, one: string) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : `${one}s`}`;

const nameOf = (audio: ExplanationAudio) =>
  `${audio.book_id} / ${audio.chapter_number}, ${audio.explanation_type}, ${audio.language_code}`;

const lengthOf = ({ duration_seconds }: ExplanationAudio) => {
  if (duration_seconds === null) return NOTHING;
  const seconds = Math.floor(duration_seconds % 60);
  return `${Math.floor(duration_seconds / 60)}:${String(seconds).padStart(2, "0")}`;
};

const shownOf = ({ rows, total }: AudioList) =>
  rows.length < total
    ? `The first ${rows.length} of ${counted(total, "explanation")}`
    : counted(total, "explanation");

const Details = ({ audio }: { audio: ExplanationAudio }) => (
  <dl className={styles.details}>
    <dt>Audio id</dt>
    <dd>{audio.audio_id ?? NOTHING}</dd>
    <dt>Voice</dt>
    <dd>{audio.voice ?? NOTHING}</dd>
    <dt>Generated at</dt>
    <dd>{audio.generated_at ? when(audio.generated_at) : NOTHING}</dd>
    <dt>TTS provider / model</dt>
    <dd>{`${audio.tts_provider ?? NOTHING} / ${audio.tts_model ?? NOTHING}`}</dd>
    <dt>Content hash</dt>
    <dd>{audio.content_hash ?? NOTHING}</dd>
  </dl>
);

interface RowProps {
  audio: ExplanationAudio;
  saving: boolean;
  onRegenerate: (audio: ExplanationAudio) => void;
  onDelete: (audio: ExplanationAudio) => void;
}

const Row = ({ audio, saving, onRegenerate, onDelete }: RowProps) => {
  const [open, setOpen] = useState(false);
  const name = nameOf(audio);

  return (
    <>
      <tr>
        <td className={parts.number}>
          {`${audio.book_id} / ${audio.chapter_number}`}
        </td>
        <td>{audio.explanation_type}</td>
        <td>{audio.language_code}</td>
        <td>{STATUS[audio.status]}</td>
        <td className={parts.number}>{lengthOf(audio)}</td>
        <td>
          <div className={styles.actions}>
            <AdminButton
              kind="link"
              off={saving}
              aria-label={`Regenerate: ${name}`}
              onClick={() => onRegenerate(audio)}
            >
              Regenerate
            </AdminButton>
            {audio.audio_id ? (
              <AdminButton
                kind="link"
                off={saving || audio.status === "stale"}
                aria-label={`Delete: ${name}`}
                onClick={() => onDelete(audio)}
              >
                Delete
              </AdminButton>
            ) : null}
            <AdminButton
              kind="link"
              aria-expanded={open}
              aria-label={`${open ? "Hide details" : "Details"}: ${name}`}
              onClick={() => setOpen(!open)}
            >
              {open ? "Hide" : "Details"}
            </AdminButton>
          </div>
        </td>
      </tr>
      {open ? (
        <tr>
          <td colSpan={6}>
            <Details audio={audio} />
          </td>
        </tr>
      ) : null}
    </>
  );
};

interface RegenerateAllProps {
  count: number;
  filters: AudioFilters;
  onClose: () => void;
  onConfirm: () => void;
}

const RegenerateAll = ({
  count,
  filters: { language, stale },
  onClose,
  onConfirm,
}: RegenerateAllProps) => (
  <Question
    title={`Regenerate ${counted(count, "audio")}?`}
    onClose={onClose}
    answers={
      <>
        <AdminButton onClick={onClose}>Cancel</AdminButton>
        <AdminButton kind="main" onClick={onConfirm}>
          {`Regenerate ${count.toLocaleString("en-US")}`}
        </AdminButton>
      </>
    }
  >
    <p>
      {stale
        ? "The stale ones in the list are made again."
        : `Every explanation ${language ? `in ${language}` : "in every language"} gets a new audio, also the ones that have a current one.`}
    </p>
    <p>Each audio is paid for when it is made.</p>
  </Question>
);

export const AudioManagement = () => {
  const [filters, setFilters] = useState<AudioFilters>({
    language: "",
    stale: false,
  });
  const [asking, setAsking] = useState(false);
  const queryKey = ["admin-audio", filters];
  const audios = useQuery({ queryKey, queryFn: () => getAudios(filters) });
  const { attempt, ...told } = useOutcome();
  const { saving, change } = useChange<AudioList>(attempt, queryKey);
  const rows = audios.data?.rows ?? [];
  const count = filters.stale ? rows.length : audios.data?.total ?? 0;

  const regenerate = (
    which: WhichAudios,
    asked: (queued: number) => string,
    refused: string,
  ) =>
    change(() => regenerateAudios(which), {
      done: (result) =>
        asked((result as { data: { job_count: number } }).data.job_count),
      failed: refusedOr(
        refused,
        "We couldn’t confirm that this was asked for. Look at the list in a few minutes before you try again.",
      ),
    });

  const regenerateOne = (audio: ExplanationAudio) =>
    regenerate(
      { explanationIds: [audio.explanation_id] },
      (queued) =>
        `A new audio for ${nameOf(audio)} was ${queued ? "asked for" : "already on its way"}.`,
      `Nothing was asked for ${nameOf(audio)}. Try again.`,
    );

  const regenerateAll = () => {
    setAsking(false);
    regenerate(
      filters.stale
        ? { explanationIds: rows.map(({ explanation_id }) => explanation_id) }
        : { filters: { languageCode: filters.language || undefined } },
      (queued) =>
        `${counted(queued, "new audio")} ${queued === 1 ? "was" : "were"} asked for.`,
      "Nothing was asked for. Try again.",
    );
  };

  const stopUsing = (audio: ExplanationAudio) =>
    change(() => deleteAudio(audio.audio_id as string), {
      done: `The audio for ${nameOf(audio)} is no longer used.`,
      failed: refusedOr(
        `The audio for ${nameOf(audio)} is still used. Try again.`,
        `We couldn’t confirm the change for ${nameOf(audio)}. Check it here before you try again.`,
      ),
    });

  return (
    <SectionPage title={sectionName("audio")}>
      <FollowedOutcome {...told} />
      <div className={styles.filters}>
        <Field
          label="Language"
          hint="A code, such as en. Leave it empty for all."
        >
          <input
            autoCapitalize="none"
            autoComplete="off"
            value={filters.language}
            onChange={({ target }) =>
              setFilters((before) => ({
                ...before,
                language: target.value.trim(),
              }))
            }
          />
        </Field>
        <AdminSwitch
          label="Stale only"
          effect="Shows only the audios whose text changed after they were made."
          on={filters.stale}
          onChange={(stale) => setFilters((before) => ({ ...before, stale }))}
        />
        <AdminButton
          off={saving || count === 0}
          onClick={() => setAsking(true)}
        >
          Regenerate Audio
        </AdminButton>
      </div>
      <Listing
        what="the audios"
        empty="No explanations match the current filters."
        items={audios.data?.rows}
        failed={audios.isError}
        onRetry={audios.refetch}
      >
        {() => (
          <>
            <p className={parts.note}>{shownOf(audios.data as AudioList)}</p>
            <div className={parts.scroller}>
              <table className={parts.table}>
                <thead>
                  <tr>
                    <th scope="col">Book / Chapter</th>
                    <th scope="col">Type</th>
                    <th scope="col">Language</th>
                    <th scope="col">Status</th>
                    <th scope="col">Duration</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((audio) => (
                    <Row
                      key={audio.audio_id ?? audio.explanation_id}
                      audio={audio}
                      saving={saving}
                      onRegenerate={regenerateOne}
                      onDelete={stopUsing}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Listing>
      {asking ? (
        <RegenerateAll
          count={count}
          filters={filters}
          onClose={() => setAsking(false)}
          onConfirm={regenerateAll}
        />
      ) : null}
    </SectionPage>
  );
};
