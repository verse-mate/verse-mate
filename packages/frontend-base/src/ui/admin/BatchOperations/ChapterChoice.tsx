import { useState } from "react";
import { AdminButton } from "../frame/AdminButton";
import { chaptersOf } from "../frame/chapters";
import parts from "../frame/parts.module.css";
import styles from "./BatchOperations.module.css";
import { inOrder, rangesOf } from "./batches";

export interface ChapterChoiceProps {
  book: string;
  chosen: number[];
  onChange: (chapters: number[]) => void;
}

export const ChapterChoice = ({
  book,
  chosen,
  onChange,
}: ChapterChoiceProps) => {
  const [open, setOpen] = useState(false);
  const all = chaptersOf(book);

  const toggle = (chapter: number, on: boolean) =>
    onChange(
      on
        ? inOrder([...chosen, chapter])
        : chosen.filter((one) => one !== chapter),
    );

  return (
    <fieldset className={parts.choices}>
      <legend>Chapters (optional)</legend>
      <div className={styles.chapters}>
        <AdminButton aria-expanded={open} onClick={() => setOpen(!open)}>
          {chosen.length ? rangesOf(chosen) : `All of ${book}`}
        </AdminButton>
        {open ? (
          <>
            <div className={parts.several}>
              <AdminButton kind="link" onClick={() => onChange(all)}>
                Select All
              </AdminButton>
              <AdminButton kind="link" onClick={() => onChange([])}>
                Clear
              </AdminButton>
            </div>
            <div className={styles.grid}>
              {all.map((chapter) => (
                <label key={chapter} className={styles.chapter}>
                  <input
                    type="checkbox"
                    checked={chosen.includes(chapter)}
                    onChange={({ target }) => toggle(chapter, target.checked)}
                  />
                  {chapter}
                </label>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </fieldset>
  );
};
