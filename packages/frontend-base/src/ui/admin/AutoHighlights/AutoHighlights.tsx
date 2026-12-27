"use client";

import { useQuery } from "@tanstack/react-query";
import { type ComponentProps, useState } from "react";
import {
  USERS_KEY,
  type User,
  getUsers,
  nameOf,
} from "../UserManagement/usersAdminApi";
import { AdminButton } from "../frame/AdminButton";
import { Check } from "../frame/Check";
import { Field } from "../frame/Field";
import { Listing } from "../frame/Listing";
import {
  type Attempt,
  FollowedOutcome,
  refusedOr,
  useOutcome,
} from "../frame/Outcome";
import { Part } from "../frame/Part";
import { SectionPage } from "../frame/SectionPage";
import { WideTable } from "../frame/WideTable";
import parts from "../frame/parts.module.css";
import { nameOf as sectionName } from "../frame/sections";
import { useChange } from "../frame/useChange";
import styles from "./AutoHighlights.module.css";
import {
  type HighlightTheme,
  type ThemeChanges,
  type ThemeOfUser,
  type ThemeOfUserChanges,
  getDefaultEnabled,
  getThemes,
  getThemesOfUser,
  saveDefaultEnabled,
  updateTheme,
  updateThemeOfUser,
} from "./autoHighlightsAdminApi";

const THEMES_KEY = ["admin-highlight-themes"];
const DEFAULT_KEY = ["admin-auto-highlights-default"];

const RELEVANCES = ["1, the most relevant", "2", "3", "4", "5, all of them"];

const nothingChanged = (name: string) =>
  refusedOr(
    `Nothing changed for ${name}. Try again.`,
    `We couldn’t confirm the change for ${name}. Check it here before you try again.`,
  );

const Mark = ({ color }: { color: string }) => (
  <span className={styles.mark} data-mark={color} aria-hidden />
);

interface RelevanceProps
  extends Omit<ComponentProps<"select">, "value" | "onChange"> {
  value: number;
  off: boolean;
  onChange: (relevance: number) => void;
}

const Relevance = ({ value, off, onChange, ...props }: RelevanceProps) => (
  <select
    {...props}
    value={value}
    aria-disabled={off || undefined}
    onChange={({ target }) => off || onChange(Number(target.value))}
  >
    {RELEVANCES.map((relevance, index) => (
      <option key={relevance} value={index + 1}>
        {relevance}
      </option>
    ))}
  </select>
);

const Themes = ({ attempt }: { attempt: Attempt }) => {
  const themes = useQuery({ queryKey: THEMES_KEY, queryFn: getThemes });
  const { saving, change } = useChange<HighlightTheme[]>(attempt, THEMES_KEY, {
    andWhatFollows: true,
  });

  const save = (
    { theme_id, name }: HighlightTheme,
    changes: ThemeChanges,
    done: string,
  ) =>
    change(
      () => updateTheme(theme_id, changes),
      { done, failed: nothingChanged(name) },
      (known) =>
        known.map((one) =>
          one.theme_id === theme_id ? { ...one, ...changes } : one,
        ),
    );

  return (
    <Part title="Highlight Themes">
      <p className={parts.note}>
        Which themes people can use, and how relevant a verse has to be before
        it is highlighted for someone who is not signed in.
      </p>
      <Listing
        what="the themes"
        empty="No themes yet."
        items={themes.data}
        failed={themes.isError}
        onRetry={themes.refetch}
      >
        {(all) => (
          <WideTable>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Description</th>
                <th scope="col">Priority</th>
                <th scope="col">Status</th>
                <th scope="col">Default Relevance</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {all.map((theme) => (
                <tr key={theme.theme_id}>
                  <td>
                    <span className={styles.name}>
                      <Mark color={theme.color} />
                      {theme.name}
                    </span>
                  </td>
                  <td>{theme.description}</td>
                  <td className={parts.number}>{theme.priority}</td>
                  <td>{theme.is_active ? "Active" : "Inactive"}</td>
                  <td>
                    <div className={`${parts.field} ${styles.relevance}`}>
                      <Relevance
                        aria-label={`Default relevance of ${theme.name}`}
                        off={saving}
                        value={theme.default_relevance_threshold}
                        onChange={(default_relevance_threshold) =>
                          save(
                            theme,
                            { default_relevance_threshold },
                            `The default relevance of ${theme.name} is now ${default_relevance_threshold}.`,
                          )
                        }
                      />
                    </div>
                  </td>
                  <td>
                    <AdminButton
                      kind="link"
                      off={saving}
                      aria-label={`${theme.is_active ? "Deactivate" : "Activate"} ${theme.name}`}
                      onClick={() =>
                        save(
                          theme,
                          { is_active: !theme.is_active },
                          `${theme.name} is ${theme.is_active ? "no longer" : "now"} active.`,
                        )
                      }
                    >
                      {theme.is_active ? "Deactivate" : "Activate"}
                    </AdminButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </WideTable>
        )}
      </Listing>
    </Part>
  );
};

const DefaultSettings = ({ attempt }: { attempt: Attempt }) => {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const enabled = useQuery({
    queryKey: DEFAULT_KEY,
    queryFn: getDefaultEnabled,
  });
  const { saving, change } = useChange<boolean>(attempt, DEFAULT_KEY);

  const save = async (on: boolean) => {
    const saved = await change(
      () => saveDefaultEnabled(on),
      {
        done: `Auto-highlights are now ${on ? "on" : "off"} by default.`,
        failed: nothingChanged("the default"),
      },
      () => on,
    );
    if (saved) setChosen(null);
  };

  return (
    <Part title="Default Settings">
      <Listing
        what="the default"
        empty=""
        items={enabled.data === undefined ? undefined : [enabled.data]}
        failed={enabled.isError}
        onRetry={enabled.refetch}
      >
        {([known]) => {
          const on = chosen ?? known;
          return (
            <div className={parts.form}>
              <Check
                label="Enable Auto-Highlights by Default"
                on={on}
                off={saving}
                onChange={setChosen}
              />
              <p className={parts.note}>
                For new people and for those who are not signed in. Each person
                can change it in their settings.
              </p>
              <AdminButton
                kind="main"
                off={saving || on === known}
                onClick={() => save(on)}
              >
                Save
              </AdminButton>
            </div>
          );
        }}
      </Listing>
    </Part>
  );
};

const ThemesOfUser = ({ user, attempt }: { user: User; attempt: Attempt }) => {
  const queryKey = [...THEMES_KEY, "of", user.id];
  const themes = useQuery({
    queryKey,
    queryFn: () => getThemesOfUser(user.id),
  });
  const { saving, change } = useChange<ThemeOfUser[]>(attempt, queryKey);

  const save = (
    { theme_id, theme_name }: ThemeOfUser,
    changes: ThemeOfUserChanges,
  ) =>
    change(
      () => updateThemeOfUser(user.id, theme_id, changes),
      {
        done: `${theme_name} was saved for ${user.email}.`,
        failed: nothingChanged(`${theme_name} of ${user.email}`),
      },
      (known) =>
        known.map((one) =>
          one.theme_id === theme_id ? { ...one, ...changes } : one,
        ),
    );

  return (
    <Listing
      what="the themes of this person"
      empty="No active themes."
      items={themes.data}
      failed={themes.isError}
      onRetry={themes.refetch}
    >
      {(all) => (
        <ul className={styles.themes}>
          {all.map((theme) => (
            <li key={theme.theme_id}>
              <fieldset className={styles.theme}>
                <legend className={styles.name}>
                  <Mark color={theme.theme_color} />
                  {theme.theme_name}
                </legend>
                <Check
                  label="Enabled"
                  on={theme.is_enabled}
                  off={saving}
                  onChange={(is_enabled) => save(theme, { is_enabled })}
                />
                <Check
                  label="Use Custom Relevance"
                  on={theme.admin_override}
                  off={saving}
                  onChange={(admin_override) => save(theme, { admin_override })}
                />
                <Field label="Relevance">
                  <Relevance
                    disabled={!theme.is_enabled}
                    off={saving}
                    value={
                      theme.admin_override
                        ? theme.relevance_threshold
                        : theme.default_relevance_threshold
                    }
                    onChange={(relevance_threshold) =>
                      save(theme, { relevance_threshold, admin_override: true })
                    }
                  />
                </Field>
              </fieldset>
            </li>
          ))}
        </ul>
      )}
    </Listing>
  );
};

const UserThemes = ({ attempt }: { attempt: Attempt }) => {
  const [chosen, setChosen] = useState("");
  const users = useQuery({ queryKey: USERS_KEY, queryFn: getUsers });

  return (
    <Part title="User Theme Management">
      <Listing
        what="the people"
        empty="Nobody has an account yet."
        items={users.data}
        failed={users.isError}
        onRetry={users.refetch}
      >
        {(all) => {
          const user = all.find(({ id }) => id === chosen);
          return (
            <div className={parts.narrow}>
              <Field label="Select User">
                <select
                  value={chosen}
                  onChange={({ target }) => setChosen(target.value)}
                >
                  <option value="">Nobody selected</option>
                  {all.map((one) => (
                    <option key={one.id} value={one.id}>
                      {`${one.email} (${nameOf(one)})`}
                    </option>
                  ))}
                </select>
              </Field>
              {user ? (
                <ThemesOfUser key={user.id} user={user} attempt={attempt} />
              ) : null}
            </div>
          );
        }}
      </Listing>
    </Part>
  );
};

export const AutoHighlights = () => {
  const { attempt, ...told } = useOutcome();

  return (
    <SectionPage title={sectionName("auto-highlights")}>
      <FollowedOutcome {...told} />
      <Themes attempt={attempt} />
      <DefaultSettings attempt={attempt} />
      <UserThemes attempt={attempt} />
    </SectionPage>
  );
};
