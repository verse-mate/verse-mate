import { useEffect } from "react";
import { SectionPage } from "./SectionPage";
import { SignInAgain } from "./SessionEnded";
import { focusSection } from "./focus";

export function NotStaff() {
  useEffect(() => focusSection(), []);

  return (
    <SectionPage title="Staff access is required">
      <div role="alert">
        <SignInAgain>
          This account no longer has it. Use one that does to go on.
        </SignInAgain>
      </div>
    </SectionPage>
  );
}
