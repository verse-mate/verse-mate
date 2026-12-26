import { useState } from "react";

export function useTryAgain(ask: () => Promise<unknown>) {
  const [trying, setTrying] = useState(false);
  const [tried, setTried] = useState(false);

  const tryAgain = async () => {
    setTrying(true);
    setTried(true);
    await ask();
    setTrying(false);
  };

  return { trying, tried, tryAgain };
}
