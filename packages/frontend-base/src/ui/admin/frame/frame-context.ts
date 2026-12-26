import { type MutableRefObject, createContext, useContext } from "react";

interface Frame {
  sessionEnded: boolean;
  shownAddress: MutableRefObject<string | null>;
}

export const FrameContext = createContext<Frame>({
  sessionEnded: false,
  shownAddress: { current: null },
});

export const useFrame = () => useContext(FrameContext);
