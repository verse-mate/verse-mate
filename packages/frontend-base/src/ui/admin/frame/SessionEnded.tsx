import { TriangleAlert } from "lucide-react";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { signInAddress } from "../../../auth/return-address";
import { useFrame } from "./frame-context";
import styles from "./frame.module.css";

export function SignInAgain({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <div className={styles.signInAgain}>
      <TriangleAlert size={20} strokeWidth={1.75} aria-hidden />
      <p>
        {children}{" "}
        <a href={signInAddress(pathname + window.location.search)}>Sign In</a>
      </p>
    </div>
  );
}

export function SessionEnded() {
  const { sessionEnded } = useFrame();
  return (
    <div role="alert">
      {sessionEnded ? <SignInAgain>Your session has ended.</SignInAgain> : null}
    </div>
  );
}
