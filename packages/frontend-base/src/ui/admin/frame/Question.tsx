import { Title } from "@radix-ui/react-dialog";
import { type ReactNode, useRef } from "react";
import { Dialog } from "../../Dialog";
import { SessionEnded } from "./SessionEnded";
import { nothingHasFocus } from "./focus";
import styles from "./parts.module.css";

export interface QuestionProps {
  title: string;
  onClose: () => void;
  answers: ReactNode;
  stacked?: boolean;
  saving?: boolean;
  wide?: boolean;
  children: ReactNode;
}

export function Question({
  title,
  onClose,
  answers,
  stacked,
  saving,
  wide,
  children,
}: QuestionProps) {
  const opener = useRef(document.activeElement);
  const heading = useRef<HTMLHeadingElement>(null);

  return (
    <Dialog
      open
      maxWidth={wide ? "720px" : "400px"}
      onOpenChange={() => saving || onClose()}
      contentProps={{
        "aria-describedby": undefined,
        onOpenAutoFocus: (event) => {
          event.preventDefault();
          heading.current?.focus();
        },
        onCloseAutoFocus: (event) => {
          event.preventDefault();
          if (nothingHasFocus() && opener.current instanceof HTMLElement)
            opener.current.focus();
        },
      }}
    >
      <div className={styles.question} data-wide={wide ? "" : undefined}>
        <Title ref={heading} tabIndex={-1}>
          {title}
        </Title>
        <SessionEnded />
        {children}
        <div className={styles.answers} data-stacked={stacked ? "" : undefined}>
          {answers}
        </div>
      </div>
    </Dialog>
  );
}
