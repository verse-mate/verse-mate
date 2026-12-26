import type { ReactNode } from "react";
import { newTab, render } from "../../../test/dom";

const { QueryClient, QueryClientProvider } = await import(
  "@tanstack/react-query"
);
const { PathnameContext } = await import(
  "next/dist/shared/lib/hooks-client-context.shared-runtime"
);
const { AdminFrame } = await import("./AdminFrame");

export const COMPUTER = 1440;
export const PHONE = 390;

export function openSection(
  address: string,
  section: ReactNode,
  width = COMPUTER,
) {
  newTab().open(address);
  const { happyDOM } = globalThis as unknown as {
    happyDOM: { setViewport: (size: { width: number }) => void };
  };
  happyDOM.setViewport({ width });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <PathnameContext.Provider value={address}>
        <AdminFrame>{section}</AdminFrame>
      </PathnameContext.Provider>
    </QueryClientProvider>,
  );
}
