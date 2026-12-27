import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId } from "react";
import styles from "./frame.module.css";
import { SECTION_GROUPS, addressOf } from "./sections";

const isInside = (address: string, pathname: string | null) =>
  pathname === address || Boolean(pathname?.startsWith(`${address}/`));

export function SectionList({ onChoose }: { onChoose?: () => void }) {
  const pathname = usePathname();
  const id = useId();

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
              return (
                <li key={section.slug}>
                  <Link
                    href={address}
                    prefetch={false}
                    onClick={onChoose}
                    aria-current={
                      isInside(address, pathname) ? "page" : undefined
                    }
                  >
                    <section.Icon size={20} strokeWidth={1.75} aria-hidden />
                    <span>{section.name}</span>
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
