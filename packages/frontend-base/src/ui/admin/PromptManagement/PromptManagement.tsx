"use client";

import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { Field } from "../frame/Field";
import { Listing } from "../frame/Listing";
import { Options } from "../frame/Options";
import {
  type Attempt,
  FollowedOutcome,
  refusedOr,
  useOutcome,
} from "../frame/Outcome";
import { Part } from "../frame/Part";
import { Question } from "../frame/Question";
import { SectionPage } from "../frame/SectionPage";
import { WideTable } from "../frame/WideTable";
import { focusSection, whileFocusStays } from "../frame/focus";
import parts from "../frame/parts.module.css";
import { nameOf } from "../frame/sections";
import { useChange } from "../frame/useChange";
import styles from "./PromptManagement.module.css";
import {
  EXPLANATIONS,
  type NewPrompt,
  PROMPTS_KEY,
  type Prompt,
  changedMeanwhile,
  createPrompt,
  deletePrompt,
  getPrompts,
  restoreDefaults,
  savePrompt,
  setPromptAsActive,
} from "./promptsAdminApi";

const TOPICS = [
  "topic-discovery",
  "topic-references",
  ...EXPLANATIONS.map((type) => `topic-${type}`),
];

const GROUPS = [
  {
    title: "System Prompts",
    create: "Create System Prompt",
    types: ["system"],
    holds: ({ kind }: Prompt) => kind === "system",
  },
  {
    title: "User Prompts for Explanations",
    create: "Create User Prompt",
    types: EXPLANATIONS,
    holds: ({ kind, type }: Prompt) =>
      kind === "user" && EXPLANATIONS.includes(type),
  },
  {
    title: "User Prompts for Topics",
    create: "Create Topic Prompt",
    types: TOPICS,
    holds: ({ kind, type }: Prompt) => kind === "user" && TOPICS.includes(type),
  },
];

const unsure = (what: string) =>
  `We couldn’t confirm that ${what}. Check it here before you try again.`;

const statusOf = ({ active, isDefault }: Prompt) =>
  `${active ? "Active" : "Inactive"}${isDefault ? ", default" : ""}`;

const templateNameOf = (type: string) =>
  EXPLANATIONS.includes(type) ? `${type}_template` : "New User Prompt";

const startOf = (
  kind: Prompt["kind"],
  type: string,
  prompts: Prompt[],
): NewPrompt => ({
  kind,
  type,
  name: kind === "system" ? "The system prompt" : templateNameOf(type),
  text:
    prompts.find(
      (prompt) => prompt.kind === kind && prompt.type === type && prompt.active,
    )?.text ?? "",
});

const ALREADY_ONE = 409;

const notSaved =
  ({ name }: Prompt) =>
  (error: unknown) =>
    changedMeanwhile(error)
      ? `Someone else changed ${name} after you opened it, so it was not saved. Copy your text, cancel, and edit it again.`
      : refusedOr(
          `${name} was not saved. Try again.`,
          unsure(`${name} was saved`),
        )(error);

const notCreated =
  ({ name, type }: NewPrompt) =>
  (error: unknown) =>
    (error as { status?: number }).status === ALREADY_ONE
      ? `There is already a ${type} prompt, and only one of each type is kept.`
      : refusedOr(
          `${name} was not created. Try again.`,
          unsure(`${name} was created`),
        )(error);

interface EditorProps {
  editing: Prompt | null;
  start: NewPrompt;
  prompts: Prompt[];
  attempt: Attempt;
  onDone: () => void;
}

const Editor = ({ editing, start, prompts, attempt, onDone }: EditorProps) => {
  const heading = useRef<HTMLHeadingElement>(null);
  const [draft, setDraft] = useState(start);
  const { saving, change } = useChange(attempt, PROMPTS_KEY);
  const ready = !saving && draft.name.trim() !== "" && draft.text.trim() !== "";

  useEffect(() => heading.current?.focus(), []);

  const changeType = (type: string) => {
    const untouched = startOf(draft.kind, draft.type, prompts);
    const next = startOf(draft.kind, type, prompts);
    setDraft({
      ...draft,
      type,
      name: draft.name === untouched.name ? next.name : draft.name,
      text: draft.text === untouched.text ? next.text : draft.text,
    });
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    const saved = editing
      ? await change(() => savePrompt(editing, draft.text), {
          done: `${editing.name} was saved.`,
          failed: notSaved(editing),
        })
      : await change(() => createPrompt(draft), {
          done: `${draft.name} was created. It is not active yet.`,
          failed: notCreated(draft),
        });
    if (saved) onDone();
  };

  return (
    <Part
      heading={heading}
      title={editing ? `Edit ${editing.name}` : "New Prompt"}
    >
      <form className={parts.form} onSubmit={save}>
        {editing || draft.kind === "system" ? null : (
          <div className={`${parts.numbers} ${parts.narrow}`}>
            <Options
              label="Explanation Type"
              options={[...EXPLANATIONS, ...TOPICS].map((type) => ({
                key: type,
                value: type,
              }))}
              value={draft.type}
              off={saving}
              onChange={changeType}
            />
            <Field label="Template Name">
              <input
                autoComplete="off"
                readOnly={saving}
                value={draft.name}
                onChange={({ target }) =>
                  setDraft({ ...draft, name: target.value })
                }
              />
            </Field>
          </div>
        )}
        <Field label="Prompt" className={styles.prompt}>
          <textarea
            readOnly={saving}
            value={draft.text}
            onChange={({ target }) =>
              setDraft({ ...draft, text: target.value })
            }
          />
        </Field>
        <div className={parts.pair}>
          <AdminButton type="submit" kind="main" off={!ready}>
            {editing ? "Save" : "Create"}
          </AdminButton>
          <AdminButton off={saving} onClick={onDone}>
            Cancel
          </AdminButton>
        </div>
      </form>
    </Part>
  );
};

interface PromptTableProps {
  prompts: Prompt[];
  saving: boolean;
  onView: (prompt: Prompt) => void;
  onEdit: (prompt: Prompt) => void;
  onAsk: (asked: Asked) => void;
}

const PromptTable = ({
  prompts,
  saving,
  onView,
  onEdit,
  onAsk,
}: PromptTableProps) => (
  <WideTable>
    <thead>
      <tr>
        <th scope="col">ID</th>
        <th scope="col">Name</th>
        <th scope="col">Status</th>
        <th scope="col">Actions</th>
      </tr>
    </thead>
    <tbody>
      {prompts.map((prompt) => (
        <tr key={prompt.id}>
          <td className={parts.number}>{prompt.id}</td>
          <td>{prompt.name}</td>
          <td className={parts.number}>{statusOf(prompt)}</td>
          <td>
            <div className={parts.actions}>
              <AdminButton
                kind="link"
                aria-label={`View ${prompt.name}`}
                onClick={() => onView(prompt)}
              >
                View
              </AdminButton>
              {prompt.isDefault ? null : (
                <>
                  <AdminButton
                    kind="link"
                    aria-label={`Edit ${prompt.name}`}
                    onClick={() => onEdit(prompt)}
                  >
                    Edit
                  </AdminButton>
                  <AdminButton
                    kind="link"
                    off={saving}
                    aria-label={`Delete ${prompt.name}`}
                    onClick={() => onAsk(deleting(prompt))}
                  >
                    Delete
                  </AdminButton>
                </>
              )}
              <AdminButton
                kind="link"
                off={saving || prompt.active}
                aria-label={`Set ${prompt.name} as active`}
                onClick={() => onAsk(activating(prompt))}
              >
                Set Active
              </AdminButton>
            </div>
          </td>
        </tr>
      ))}
    </tbody>
  </WideTable>
);

interface Asked {
  title: string;
  about: string[];
  answer: string;
  kind: "main" | "danger";
  removes?: boolean;
  send: () => Promise<unknown>;
  done: string;
  failed: (error: unknown) => string;
}

const deleting = (prompt: Prompt): Asked => ({
  title: `Delete ${prompt.name}?`,
  about: [
    ...(prompt.active
      ? [
          "It is the one in use, so the AI has none to work with until another one of its type is active.",
        ]
      : []),
    "This can’t be undone.",
  ],
  answer: "Delete",
  kind: "danger",
  removes: true,
  send: () => deletePrompt(prompt),
  done: `${prompt.name} was deleted.`,
  failed: refusedOr(
    `${prompt.name} was not deleted. Try again.`,
    unsure(`${prompt.name} was deleted`),
  ),
});

const activating = (prompt: Prompt): Asked => ({
  title: `Set ${prompt.name} as active?`,
  about: [
    "The AI uses it from now on, in place of the active one of its type.",
  ],
  answer: "Set as Active",
  kind: "main",
  send: () => setPromptAsActive(prompt),
  done: `${prompt.name} is now active.`,
  failed: refusedOr(
    `${prompt.name} was not set as active. Try again.`,
    unsure(`${prompt.name} is active`),
  ),
});

const RESTORING: Asked = {
  title: "Restore the default prompts?",
  about: [
    "The default system, summary, byline and detailed prompts become the active ones. No text changes.",
  ],
  answer: "Restore",
  kind: "main",
  send: restoreDefaults,
  done: "The default prompts are active again.",
  failed: refusedOr(
    "The default prompts were not restored. Try again.",
    unsure("the default prompts are active"),
  ),
};

interface PromptDetailsProps {
  prompt: Prompt;
  onClose: () => void;
  onEdit: () => void;
}

const PromptDetails = ({ prompt, onClose, onEdit }: PromptDetailsProps) => (
  <Question
    wide
    title={prompt.name}
    onClose={onClose}
    answers={
      <>
        <AdminButton onClick={onClose}>Close</AdminButton>
        {prompt.isDefault ? null : (
          <AdminButton kind="main" onClick={onEdit}>
            Edit
          </AdminButton>
        )}
      </>
    }
  >
    <p className={parts.note}>{statusOf(prompt)}</p>
    <p className={parts.whole}>{prompt.text}</p>
  </Question>
);

export const PromptManagement = () => {
  const { attempt, ...told } = useOutcome();
  const [viewing, setViewing] = useState<Prompt | null>(null);
  const [asking, setAsking] = useState<Asked | null>(null);
  const [writing, setWriting] = useState<Pick<
    EditorProps,
    "editing" | "start"
  > | null>(null);
  const fromHere = useRef(whileFocusStays());
  const prompts = useQuery({ queryKey: PROMPTS_KEY, queryFn: getPrompts });
  const { saving, change } = useChange(attempt, PROMPTS_KEY);

  const edit = (prompt: Prompt) => {
    setViewing(null);
    setWriting({ editing: prompt, start: prompt });
  };

  const ask = (asked: Asked) => {
    fromHere.current = whileFocusStays();
    setAsking(asked);
  };

  const act = async ({ send, done, failed, removes }: Asked) => {
    setAsking(null);
    const saved = await change(send, { done, failed });
    if (saved && removes) fromHere.current(focusSection);
  };

  const create = (types: string[], all: Prompt[]) => {
    const kind = types[0] === "system" ? "system" : "user";
    const type =
      types.find((one) => !all.some((prompt) => prompt.type === one)) ??
      types[0];
    setWriting({ editing: null, start: startOf(kind, type, all) });
  };

  return (
    <SectionPage title={nameOf("prompts")}>
      <FollowedOutcome {...told} />
      {writing && prompts.data ? (
        <Editor
          {...writing}
          prompts={prompts.data}
          attempt={attempt}
          onDone={() => {
            setWriting(null);
            focusSection();
          }}
        />
      ) : (
        <Listing
          what="the prompts"
          empty="No prompts yet."
          items={prompts.data}
          failed={prompts.isError}
          onRetry={prompts.refetch}
        >
          {(all) => (
            <>
              {GROUPS.map(({ title, create: name, types, holds }) => (
                <Part key={title} title={title}>
                  <div className={parts.several}>
                    <AdminButton onClick={() => create(types, all)}>
                      {name}
                    </AdminButton>
                  </div>
                  <PromptTable
                    prompts={all.filter(holds)}
                    saving={saving}
                    onView={setViewing}
                    onEdit={edit}
                    onAsk={ask}
                  />
                </Part>
              ))}
              <Part title="Defaults">
                <p className={parts.note}>
                  Puts the default prompts back in use. It changes no text.
                </p>
                <div className={parts.several}>
                  <AdminButton off={saving} onClick={() => ask(RESTORING)}>
                    Restore Default Prompts
                  </AdminButton>
                </div>
              </Part>
            </>
          )}
        </Listing>
      )}
      {viewing ? (
        <PromptDetails
          prompt={viewing}
          onClose={() => setViewing(null)}
          onEdit={() => edit(viewing)}
        />
      ) : null}
      {asking ? (
        <Question
          title={asking.title}
          onClose={() => setAsking(null)}
          answers={
            <>
              <AdminButton onClick={() => setAsking(null)}>Cancel</AdminButton>
              <AdminButton kind={asking.kind} onClick={() => act(asking)}>
                {asking.answer}
              </AdminButton>
            </>
          }
        >
          {asking.about.map((sentence) => (
            <p key={sentence}>{sentence}</p>
          ))}
        </Question>
      ) : null}
    </SectionPage>
  );
};
