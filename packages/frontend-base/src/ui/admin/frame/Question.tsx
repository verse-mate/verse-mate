import { Title } from "@radix-ui/react-dialog";
import { type ReactNode, useRef } from "react";
import { Dialog } from "../../Dialog";
import { SessionEnded } from "./SessionEnded";
import styles from "./parts.module.css";

export interface QuestionProps {
  title: string;
  onClose: () => void;
  answers: ReactNode;
  stacked?: boolean;
  saving?: boolean;
  children: ReactNode;
}

const nothingHasFocus = () =>
  !document.activeElement || document.activeElement === document.body;

export function Question({
  title,
  onClose,
  answers,
  stacked,
  saving,
  children,
}: QuestionProps) {
  const opener = useRef(document.activeElement);
  const heading = useRef<HTMLHeadingElement>(null);

  return (
    <Dialog
      open
      maxWidth="400px"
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
      <div className={styles.question}>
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
