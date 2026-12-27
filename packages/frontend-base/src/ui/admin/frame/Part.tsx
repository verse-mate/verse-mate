import type { ReactNode, Ref } from "react";
import styles from "./parts.module.css";

export interface PartProps {
  title: string;
  beside?: string;
  heading?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}

export const Part = ({ title, beside, heading, children }: PartProps) => (
  <section className={styles.part}>
    <h2 ref={heading} tabIndex={-1}>
      {title}
      {beside ? <span>{beside}</span> : null}
    </h2>
    {children}
  </section>
);
