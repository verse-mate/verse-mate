import { TriangleAlert } from "lucide-react";
import { usePathname } from "next/navigation";
import { signInAddress } from "../../../auth/return-address";
import { useFrame } from "./frame-context";
import styles from "./frame.module.css";

export function SessionEnded() {
  const { sessionEnded } = useFrame();
  const pathname = usePathname();

  return (
    <div role="alert">
      {sessionEnded ? (
        <div className={styles.sessionEnded}>
          <TriangleAlert size={20} strokeWidth={1.75} aria-hidden />
          <p>
            Your session has ended.{" "}
            <a href={signInAddress(pathname + window.location.search)}>
              Sign In
            </a>
          </p>
        </div>
      ) : null}
    </div>
  );
}
