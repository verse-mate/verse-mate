import { CircleCheck, TriangleAlert } from "lucide-react";
import { atom } from "nanostores";
import { type ReactNode, useCallback, useState } from "react";
import { useStore } from "../../../utils/use-store";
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

const wasRefused = (error: unknown) => {
  const { status } = error as { status?: number };
  return status !== undefined && status < 500;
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

export const nothingSaid = () => atom<Said>({});

export function useOutcome(kept?: ReturnType<typeof nothingSaid>) {
  const [own] = useState(nothingSaid);
  const said = kept ?? own;
  const told = useStore(said);

  const attempt = useCallback(
    async <T,>(action: () => Promise<T>, { done, failed }: Sentences<T>) => {
      said.set({});
      try {
        const result = await action();
        const refusal = refusalOf(result);
        if (refusal) throw refusal;
        const sentence = typeof done === "function" ? done(result) : done;
        const { success } = said.get();
        said.set({ ...said.get(), success: and(success, sentence) });
        return true;
      } catch (error) {
        const sentence = typeof failed === "function" ? failed(error) : failed;
        said.set({ ...said.get(), error: and(said.get().error, sentence) });
        return false;
      }
    },
    [said],
  );

  return { ...told, attempt };
}
