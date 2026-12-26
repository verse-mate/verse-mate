import { CircleCheck, CloudOff } from "lucide-react";
import {
  type MutableRefObject,
  type ReactNode,
  useEffect,
  useRef,
} from "react";
import styles from "./moderation.module.css";

const ICON = { done: CircleCheck, failed: CloudOff };

export interface BigMessageProps {
  icon: keyof typeof ICON;
  title: string;
  landing?: MutableRefObject<unknown>;
  children?: ReactNode;
}

export function BigMessage({
  icon,
  title,
  landing,
  children,
}: BigMessageProps) {
  const Icon = ICON[icon];
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!landing?.current) return;
    landing.current = null;
    heading.current?.focus();
  }, [landing]);

  return (
    <div className={styles.bigMessage}>
      <Icon size={40} strokeWidth={1.5} aria-hidden />
      <h2 ref={heading} tabIndex={-1}>
        {title}
      </h2>
      {children}
    </div>
  );
}
