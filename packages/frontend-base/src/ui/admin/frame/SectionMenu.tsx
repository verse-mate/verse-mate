import * as Dialog from "@radix-ui/react-dialog";
import { Menu, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Account } from "./Account";
import { Logo } from "./Logo";
import { SectionList } from "./SectionList";
import styles from "./frame.module.css";

const COMPUTER = "(min-width: 761px)";

export function SectionMenu() {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const computer = window.matchMedia(COMPUTER);
    const closeOnComputer = () => {
      if (computer.matches) setOpen(false);
    };
    computer.addEventListener("change", closeOnComputer);
    return () => computer.removeEventListener("change", closeOnComputer);
  }, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        className={`${styles.iconButton} ${styles.menuButton}`}
        aria-label="Admin sections"
      >
        <Menu size={24} strokeWidth={1.75} aria-hidden />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Content className={styles.menu} aria-describedby={undefined}>
          <div className={styles.menuBar}>
            <Dialog.Close
              className={styles.iconButton}
              aria-label="Close the menu"
            >
              <X size={24} strokeWidth={1.75} aria-hidden />
            </Dialog.Close>
            <Dialog.Title asChild>
              <h1 aria-label="Admin sections">
                <Logo />
              </h1>
            </Dialog.Title>
          </div>
          <SectionList onChoose={close} />
          <Account />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
