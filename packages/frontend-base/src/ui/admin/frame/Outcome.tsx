import { CircleCheck, TriangleAlert } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import styles from "./parts.module.css";

const SIGN = {
  error: TriangleAlert,
  notice: TriangleAlert,
  success: CircleCheck,
};

export function Message({
  kind,
  children,
}: { kind: keyof typeof SIGN; children: ReactNode }) {
  const Sign = SIGN[kind];
  return (
    <div className={styles.message} data-kind={kind}>
      <Sign size={20} strokeWidth={1.75} aria-hidden />
      <div className={styles.said}>{children}</div>
    </div>
  );
}

interface Told {
  error?: ReactNode;
  success?: ReactNode;
}

interface Said {
  error?: string;
  success?: string;
}

export function Outcome({ error, success }: Told) {
  return (
    <>
      <div role="alert" className={styles.region}>
        {error ? <Message kind="error">{error}</Message> : null}
      </div>
      <output className={styles.region}>
        {success ? <Message kind="success">{success}</Message> : null}
      </output>
    </>
  );
}

export const FollowedOutcome = (told: Told) => (
  <div className={styles.followed}>
    <Outcome {...told} />
  </div>
);

interface Sentences<T> {
  done?: string | ((result: T) => string);
  failed: string | ((error: unknown) => string);
}

const NO_ANSWER_FROM_US = 502;

const wasRefused = (error: unknown) => {
  const { status } = error as { status?: number };
  return status !== undefined && status < NO_ANSWER_FROM_US;
};

export const refusedOr =
  (refused: string, unsure: string) => (error: unknown) =>
    wasRefused(error) ? refused : unsure;

const and = (said: string | undefined, more: string | undefined) =>
  [said, more].filter(Boolean).join(" ");

const refusalOf = (result: unknown) =>
  result && typeof result === "object" && "error" in result
    ? result.error
    : null;

export type Attempt = ReturnType<typeof useOutcome>["attempt"];

export function useOutcome() {
  const [told, setTold] = useState<Said>({});

  const attempt = useCallback(
    async <T,>(action: () => Promise<T>, { done, failed }: Sentences<T>) => {
      setTold({});
      try {
        const result = await action();
        const refusal = refusalOf(result);
        if (refusal) throw refusal;
        const sentence = typeof done === "function" ? done(result) : done;
        setTold((said) => ({ ...said, success: and(said.success, sentence) }));
        return true;
      } catch (error) {
        const sentence = typeof failed === "function" ? failed(error) : failed;
        setTold((said) => ({ ...said, error: and(said.error, sentence) }));
        return false;
      }
    },
    [],
  );

  return { ...told, attempt };
}
