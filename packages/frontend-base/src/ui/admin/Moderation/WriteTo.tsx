import { Copy, Mail } from "lucide-react";
import { AdminButton } from "../frame/AdminButton";
import { useOutcome } from "../frame/Outcome";
import { first, since } from "./copy";
import styles from "./moderation.module.css";
import type { Item } from "./moderationApi";
import { mailTo, messageTo } from "./writing";

export interface WriteToProps {
  item: Item;
  say: (toast: string) => void;
}

export function WriteTo({ item, say }: WriteToProps) {
  const { attempt, error } = useOutcome();
  if (!item.person) return null;
  const { email } = item.person;
  const name = first(item.person.name) || email;
  const message = messageTo(name, item.language);

  const copy = async (text: string, done: string, failed: string) => {
    if (await attempt(() => navigator.clipboard.writeText(text), { failed }))
      say(done);
  };

  return (
    <div className={styles.write}>
      <p>
        {item.kind === "help"
          ? `Write to ${name} today. The comment was sent ${since(item.sent_at ?? item.opened_at)} ago.`
          : `If ${name} may be in danger, write today.`}
      </p>
      <div className={styles.buttons}>
        <a className={styles.mail} href={mailTo(email, message)}>
          <Mail size={20} strokeWidth={1.75} aria-hidden />
          Write to {name}
          <span className={styles.hidden}>, opens your mail app</span>
        </a>
        <AdminButton
          onClick={() =>
            copy(
              email,
              `${name}’s address is copied.`,
              "Could not copy the address. Select it below instead.",
            )
          }
        >
          <Copy size={20} strokeWidth={1.75} aria-hidden />
          Copy Address
        </AdminButton>
        <AdminButton
          onClick={() =>
            copy(
              message.body,
              "The message is copied.",
              `Could not copy the message. Use Write to ${name} instead.`,
            )
          }
        >
          <Copy size={20} strokeWidth={1.75} aria-hidden />
          Copy Message
        </AdminButton>
      </div>
      <div role="alert">
        {error ? <p className={styles.error}>{error}</p> : null}
      </div>
    </div>
  );
}
