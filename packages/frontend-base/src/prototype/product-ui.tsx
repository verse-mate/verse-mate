import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";

export type Variant = { theme?: string; locale?: string };

export type ProductUi = {
  Providers: (props: { children: ReactNode }) => ReactNode;
  applyVariant?: (variant: Variant) => void;
  onStateChange?: () => void;
};

function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

export const productUi: ProductUi = { Providers };
