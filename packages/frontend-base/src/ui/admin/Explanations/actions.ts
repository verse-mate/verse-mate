import { refusedOr } from "../frame/Outcome";
import { counted } from "../frame/words";
import {
  type Place,
  deleteInactive,
  setActiveAsDefault,
  setDefaultAsActive,
  setVersionAsActive,
} from "./explanationsAdminApi";

export interface Action {
  name: string;
  kind?: "danger";
  question: string;
  about: string;
  answer: string;
  send: (place: Place) => Promise<number>;
  done: (count: number) => string;
  failed: (error: unknown) => string;
}

const unsure = (what: string) =>
  `We couldn’t confirm that ${what}. Look at the list before you try again.`;

const NOTHING_CHANGED = "Nothing changed. Try again.";

const are = (count: number) => (count === 1 ? "is" : "are");

export const ACTIONS: Action[] = [
  {
    name: "Delete Inactive",
    kind: "danger",
    question: "Delete the inactive explanations?",
    about:
      "Each one that is neither active nor a default goes, with its audio and its ratings. This can’t be undone.",
    answer: "Delete",
    send: deleteInactive,
    done: (count) =>
      count
        ? `${counted(count, "inactive explanation")} ${count === 1 ? "was" : "were"} deleted.`
        : "There was nothing inactive to delete.",
    failed: refusedOr(
      "Nothing was deleted. Try again.",
      unsure("the inactive ones were deleted"),
    ),
  },
  {
    name: "Set Default as Active",
    question: "Set the default as active?",
    about:
      "Readers get the default of each explanation. One with no default stays as it is.",
    answer: "Set as Active",
    send: setDefaultAsActive,
    done: (count) =>
      count
        ? `${counted(count, "default explanation")} ${are(count)} now active.`
        : "There is no default here, so nothing changed.",
    failed: refusedOr(NOTHING_CHANGED, unsure("the default is active")),
  },
  {
    name: "Set Active as Default",
    question: "Set the active as default?",
    about:
      "The explanations readers get now become the default, in place of the ones that are the default today.",
    answer: "Set as Default",
    send: setActiveAsDefault,
    done: (count) =>
      count
        ? `${counted(count, "explanation")} ${are(count)} now the default.`
        : "There is nothing active here, so nothing changed.",
    failed: refusedOr(
      NOTHING_CHANGED,
      unsure("the active ones are the default"),
    ),
  },
];

const SOME_HAVE_NO_SUCH_VERSION = 409;

export const settingVersion = (version: number): Action => ({
  name: "Set Active Version",
  question: `Set version ${version} as active?`,
  about: `Readers get version ${version} of each explanation. If one of them has no version ${version}, nothing changes.`,
  answer: "Set as Active",
  send: (place) => setVersionAsActive(place, version),
  done: (count) =>
    count
      ? `Version ${version} is now active, for ${counted(count, "explanation")}.`
      : `There is no version ${version} here, so nothing changed.`,
  failed: (error) =>
    (error as { status?: number }).status === SOME_HAVE_NO_SUCH_VERSION
      ? `Not every explanation here has a version ${version}, so nothing changed.`
      : refusedOr(
          NOTHING_CHANGED,
          unsure(`version ${version} is active`),
        )(error),
});
