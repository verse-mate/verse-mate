import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId } from "react";
import { useCount } from "../Moderation/useCount";
import styles from "./frame.module.css";
import { SECTION_GROUPS, addressOf } from "./sections";

const isInside = (address: string, pathname: string | null) =>
  pathname === address || Boolean(pathname?.startsWith(`${address}/`));

const MODERATION = addressOf({ slug: "moderation" });

function Waiting({ number, warns }: { number?: number; warns: boolean }) {
  return (
    <b className={styles.count}>
      {warns ? <TriangleAlert size={16} strokeWidth={2} aria-hidden /> : null}
      {number}
    </b>
  );
}

function useWaitingItems(inModeration: boolean) {
  const { data, isError } = useCount();
  if (isError)
    return inModeration
      ? null
      : { name: "Moderation, could not check what waits", warns: true };
  if (!data?.waiting) return null;
  const urgent = data.urgent ? `, ${data.urgent} urgent` : "";
  return {
    name: `Moderation, ${data.waiting} waiting${urgent}`,
    number: data.waiting,
    warns: data.urgent > 0,
  };
}

export function SectionList({ onChoose }: { onChoose?: () => void }) {
  const pathname = usePathname();
  const id = useId();
  const moderation = useWaitingItems(isInside(MODERATION, pathname));

  return (
    <nav className={styles.sections} aria-label="Admin sections">
      {SECTION_GROUPS.map(({ name, sections }) => (
        <div key={name}>
          <p id={`${id}${name}`} className={styles.group}>
            {name}
          </p>
          <ul aria-labelledby={`${id}${name}`}>
            {sections.map((section) => {
              const address = addressOf(section);
              const waiting = address === MODERATION ? moderation : null;
              return (
                <li key={section.slug}>
                  <Link
                    href={address}
                    prefetch={false}
                    onClick={onChoose}
                    aria-current={
                      isInside(address, pathname) ? "page" : undefined
                    }
                    aria-label={waiting?.name}
                  >
                    <section.Icon size={20} strokeWidth={1.75} aria-hidden />
                    <span>{section.name}</span>
                    {waiting ? <Waiting {...waiting} /> : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
