import { type LostAccess, getAccessToken, whenAccessIsLost } from "backend-api";
import { useEffect, useState } from "react";

interface Loss {
  what: LostAccess;
  token: string | null;
}

export function useLostAccess() {
  const [loss, setLoss] = useState<Loss | null>(null);

  useEffect(
    () =>
      whenAccessIsLost((what) => setLoss({ what, token: getAccessToken() })),
    [],
  );

  useEffect(() => {
    if (!loss) return;
    const lookForANewSession = () => {
      const token = getAccessToken();
      if (token && token !== loss.token) setLoss(null);
    };
    window.addEventListener("focus", lookForANewSession);
    return () => window.removeEventListener("focus", lookForANewSession);
  }, [loss]);

  return loss?.what ?? null;
}
