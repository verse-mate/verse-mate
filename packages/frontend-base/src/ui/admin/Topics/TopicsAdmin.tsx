"use client";

import { useQuery } from "@tanstack/react-query";
import { type ChangeEvent, type FormEvent, useRef, useState } from "react";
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
import { Part } from "../frame/Part";
import { Question } from "../frame/Question";
import { SectionPage } from "../frame/SectionPage";
import { WideTable } from "../frame/WideTable";
import { whileFocusStays } from "../frame/focus";
import parts from "../frame/parts.module.css";
import { nameOf } from "../frame/sections";
import { useChange } from "../frame/useChange";
import { useWriting } from "../frame/useWriting";
import {
  CATEGORIES,
  type Sorted,
  type Topic,
  type TopicInput,
  createTopic,
  deleteTopic,
  getTopics,
  sortTopics,
  updateTopic,
} from "./topicsAdminApi";

const TOPICS_KEY = ["admin-topics"];

type Category = (typeof CATEGORIES)[number];

const NEW_TOPIC = {
  name: "",
  description: "",
  category: CATEGORIES[0].id,
  order: "",
  active: true,
};

type WrittenTopic = typeof NEW_TOPIC;

const writtenFrom = (topic: Topic): WrittenTopic => ({
  name: topic.name,
  description: topic.description ?? "",
  category: topic.category,
  order: String(topic.sort_order ?? ""),
  active: topic.is_active,
});

const inputFrom = (written: WrittenTopic): TopicInput => ({
  name: written.name.trim(),
  description: written.description.trim() || null,
  category: written.category,
  sort_order: written.order === "" ? null : Number(written.order),
  is_active: written.active,
});

const unsure = (what: string) =>
  `We couldn’t confirm that ${what}. Check it here before you try again.`;

interface TopicFormProps {
  editing: Topic | null;
  attempt: Attempt;
  onDone: () => void;
}

const TopicForm = ({ editing, attempt, onDone }: TopicFormProps) => {
  const {
    written,
    write: setWritten,
    stillShows,
  } = useWriting(editing ? writtenFrom(editing) : NEW_TOPIC);
  const { saving, change } = useChange(attempt, TOPICS_KEY);
  const creating = saving && !editing;
  const ready = !saving && written.name.trim() !== "";

  const write = (more: Partial<typeof written>) =>
    creating || setWritten((before) => ({ ...before, ...more }));

  const field = (name: "name" | "description" | "category" | "order") => ({
    value: written[name],
    readOnly: creating,
    onChange: ({
      target,
    }: ChangeEvent<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >) => write({ [name]: target.value }),
  });

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    const input = inputFrom(written);
    const done = editing ? "saved" : "created";
    const saved = await change(
      () =>
        editing ? updateTopic(editing.topic_id, input) : createTopic(input),
      {
        done: `${input.name} was ${done}.`,
        failed: refusedOr(
          `${input.name} was not ${done}. Try again.`,
          unsure(`${input.name} was ${done}`),
        ),
      },
    );
    if (!saved || !stillShows(written)) return;
    setWritten(NEW_TOPIC);
    onDone();
  };

  return (
    <form className={parts.form} onSubmit={save}>
      <Field label="Name">
        <input autoComplete="off" {...field("name")} />
      </Field>
      <Field label="Description (optional)">
        <textarea rows={3} {...field("description")} />
      </Field>
      <Field label="Category">
        <select {...field("category")}>
          {CATEGORIES.map(({ id, one }) => (
            <option key={id} value={id}>
              {one}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Sort Order (optional)">
        <input type="number" {...field("order")} />
      </Field>
      <AdminSwitch
        label="Active"
        effect="Readers see only the topics that are active."
        on={written.active}
        off={creating}
        onChange={(active) => write({ active })}
      />
      <div className={parts.pair}>
        <AdminButton type="submit" kind="main" off={!ready}>
          {editing ? "Save Topic" : "Create Topic"}
        </AdminButton>
        {editing ? <AdminButton onClick={onDone}>Cancel</AdminButton> : null}
      </div>
    </form>
  );
};

const sortedWords = (many: string, { sortedCount = 0, total = 0 }: Sorted) => {
  if (total === 0) return `There are no active ${many.toLowerCase()} to sort.`;
  if (sortedCount === total) return `${many} were sorted, ${total} in all.`;
  return `The AI placed ${sortedCount} of ${total} ${many.toLowerCase()}. The others keep the number they had.`;
};

const Sorting = ({ attempt }: { attempt: Attempt }) => {
  const [asking, setAsking] = useState<Category | null>(null);
  const [sorted, setSorted] = useState<Category | null>(null);
  const { saving, change } = useChange(attempt, TOPICS_KEY);

  const sort = (category: Category) => {
    const { id, many } = category;
    setAsking(null);
    setSorted(category);
    change(() => sortTopics(id), {
      done: (result) =>
        sortedWords(
          many,
          (result as Awaited<ReturnType<typeof sortTopics>>).data,
        ),
      failed: refusedOr(
        `${many} were not sorted. Try again.`,
        unsure(`the ${many.toLowerCase()} were sorted`),
      ),
    });
  };

  return (
    <>
      <div className={parts.several}>
        {CATEGORIES.map((category) => (
          <AdminButton
            key={category.id}
            off={saving}
            onClick={() => setAsking(category)}
          >
            {saving && sorted === category
              ? `Sorting ${category.many}…`
              : `Sort ${category.many} ${category.order}`}
          </AdminButton>
        ))}
      </div>
      {asking ? (
        <Question
          title={`Sort ${asking.many.toLowerCase()} ${asking.order.toLowerCase()}?`}
          onClose={() => setAsking(null)}
          answers={
            <>
              <AdminButton onClick={() => setAsking(null)}>Cancel</AdminButton>
              <AdminButton kind="main" onClick={() => sort(asking)}>
                Sort
              </AdminButton>
            </>
          }
        >
          <p>
            AI chooses the order, which takes a while, and the sort order of
            each active one is written again.
          </p>
        </Question>
      ) : null}
    </>
  );
};

interface TopicTableProps {
  topics: Topic[];
  saving: boolean;
  onEdit: (topic: Topic) => void;
  onDelete: (topic: Topic) => void;
}

const TopicTable = ({ topics, saving, onEdit, onDelete }: TopicTableProps) => (
  <WideTable>
    <thead>
      <tr>
        <th scope="col">Name</th>
        <th scope="col">Description</th>
        <th scope="col">Sort Order</th>
        <th scope="col">Active</th>
        <th scope="col">Actions</th>
      </tr>
    </thead>
    <tbody>
      {topics.map((topic) => (
        <tr key={topic.topic_id}>
          <td>{topic.name}</td>
          <td>{topic.description}</td>
          <td className={parts.number}>{topic.sort_order}</td>
          <td>{topic.is_active ? "Yes" : "No"}</td>
          <td>
            <div className={parts.actions}>
              <AdminButton
                kind="link"
                aria-label={`Edit ${topic.name}`}
                onClick={() => onEdit(topic)}
              >
                Edit
              </AdminButton>
              <AdminButton
                kind="link"
                off={saving}
                aria-label={`Delete ${topic.name}`}
                onClick={() => onDelete(topic)}
              >
                Delete
              </AdminButton>
            </div>
          </td>
        </tr>
      ))}
    </tbody>
  </WideTable>
);

const byCategory = (topics: Topic[]) => {
  const groups = new Map<string, Topic[]>();
  for (const topic of topics) {
    const group = groups.get(topic.category);
    if (group) group.push(topic);
    else groups.set(topic.category, [topic]);
  }
  return [...groups];
};

interface TopicsProps {
  attempt: Attempt;
  onEdit: (topic: Topic) => void;
  onDeleted: (topic: Topic) => void;
}

const Topics = ({ attempt, onEdit, onDeleted }: TopicsProps) => {
  const heading = useRef<HTMLHeadingElement>(null);
  const fromHere = useRef(whileFocusStays());
  const [leaving, setLeaving] = useState<Topic | null>(null);
  const topics = useQuery({ queryKey: TOPICS_KEY, queryFn: getTopics });
  const { saving, change } = useChange<Topic[]>(attempt, TOPICS_KEY);

  const ask = (topic: Topic) => {
    fromHere.current = whileFocusStays();
    setLeaving(topic);
  };

  const remove = async (topic: Topic) => {
    setLeaving(null);
    const deleted = await change(
      () => deleteTopic(topic.topic_id),
      {
        done: `${topic.name} was deleted.`,
        failed: refusedOr(
          `${topic.name} was not deleted. Try again.`,
          unsure(`${topic.name} was deleted`),
        ),
      },
      (known) => known.filter(({ topic_id }) => topic_id !== topic.topic_id),
    );
    if (!deleted) return;
    onDeleted(topic);
    fromHere.current(() => heading.current?.focus());
  };

  return (
    <Part heading={heading} title="Existing Topics">
      <Sorting attempt={attempt} />
      <Listing
        what="the topics"
        empty="No topics yet."
        items={topics.data}
        failed={topics.isError}
        onRetry={topics.refetch}
      >
        {(all) =>
          byCategory(all).map(([category, group]) => (
            <div key={category} className={parts.group}>
              <h3>
                {CATEGORIES.find(({ id }) => id === category)?.many ?? category}
              </h3>
              <TopicTable
                topics={group}
                saving={saving}
                onEdit={onEdit}
                onDelete={ask}
              />
            </div>
          ))
        }
      </Listing>
      {leaving ? (
        <Question
          title={`Delete ${leaving.name}?`}
          onClose={() => setLeaving(null)}
          answers={
            <>
              <AdminButton onClick={() => setLeaving(null)}>Cancel</AdminButton>
              <AdminButton kind="danger" onClick={() => remove(leaving)}>
                Delete
              </AdminButton>
            </>
          }
        >
          <p>
            Its explanations, references and translations go with it. This can’t
            be undone.
          </p>
        </Question>
      ) : null}
    </Part>
  );
};

export const TopicsAdmin = () => {
  const { attempt, ...told } = useOutcome();
  const heading = useRef<HTMLHeadingElement>(null);
  const [editing, setEditing] = useState<Topic | null>(null);

  const edit = (topic: Topic | null) => {
    setEditing(topic);
    heading.current?.focus();
  };

  return (
    <SectionPage title={nameOf("topics")}>
      <FollowedOutcome {...told} />
      <Part
        heading={heading}
        title={editing ? `Edit ${editing.name}` : "Create New Topic"}
      >
        <div className={parts.narrow}>
          <TopicForm
            key={editing?.topic_id}
            editing={editing}
            attempt={attempt}
            onDone={() => editing && edit(null)}
          />
        </div>
      </Part>
      <Topics
        attempt={attempt}
        onEdit={edit}
        onDeleted={({ topic_id }) =>
          setEditing((now) => (now?.topic_id === topic_id ? null : now))
        }
      />
    </SectionPage>
  );
};
