import ReactDiffViewer, { DiffMethod } from "react-diff-viewer-continued";
import { useIsPhone } from "../frame/useIsPhone";
import styles from "./Playground.module.css";
import type { Written } from "./setup";

const PAGE = "var(--admin-page)";
const INK = "var(--admin-ink)";
const INK_2 = "var(--admin-ink-2)";
const LINE = "var(--admin-line)";

const THEME = {
  variables: {
    light: {
      diffViewerBackground: PAGE,
      diffViewerColor: INK,
      addedBackground: PAGE,
      addedColor: INK,
      removedBackground: PAGE,
      removedColor: INK,
      changedBackground: PAGE,
      wordAddedBackground: "var(--admin-mark-green)",
      wordRemovedBackground: "var(--admin-mark-pink)",
      emptyLineBackground: PAGE,
      diffViewerTitleBackground: "var(--admin-card)",
      diffViewerTitleColor: INK_2,
      diffViewerTitleBorderColor: LINE,
    },
  },
  wordDiff: { display: "inline", padding: 0, wordBreak: "normal" as const },
  wordRemoved: { textDecoration: "line-through" },
  contentText: { overflowWrap: "anywhere" as const, fontFamily: "inherit" },
};

const asLines = (text: string) => text.replace(/\r\n/g, "\n").trim();

export const Difference = ({
  saved,
  text,
}: Pick<Written, "saved" | "text">) => {
  const isPhone = useIsPhone();
  return (
    <div className={styles.difference}>
      <ReactDiffViewer
        hideLineNumbers
        showDiffOnly={false}
        splitView={!isPhone}
        oldValue={asLines(saved)}
        newValue={asLines(text)}
        leftTitle={isPhone ? "What Changes" : "Saved"}
        rightTitle="Changed Here"
        compareMethod={DiffMethod.WORDS}
        styles={THEME}
      />
    </div>
  );
};
