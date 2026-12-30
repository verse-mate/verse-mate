export const ADMIN_HOME = "/admin";
export const LOGIN_PATH = "/login";
export const RETURN_ADDRESS_PARAM = "next";

const ANY_ORIGIN = "https://admin.invalid";
const ADMIN_PATH = /^\/admin(\/[\w-]+)*\/?$/;
const FRAMEWORK_PARAM = "_rsc";

const KEPT_ADDRESS_KEY = "adminReturnAddress";

function parsed(asked: string): URL | null {
  try {
    return new URL(asked, ANY_ORIGIN);
  } catch {
    return null;
  }
}

export function returnAddress(asked: string | null | undefined): string {
  const address = asked ? parsed(asked) : null;
  if (address?.origin !== ANY_ORIGIN || !ADMIN_PATH.test(address.pathname)) {
    return ADMIN_HOME;
  }
  if (address.searchParams.has(FRAMEWORK_PARAM)) {
    address.searchParams.delete(FRAMEWORK_PARAM);
  }
  return `${address.pathname}${address.search}`;
}

export function signInAddress(
  from: string | null | undefined,
  also: Record<string, string> = {},
): string {
  const query = new URLSearchParams(also);
  const address = returnAddress(from);
  if (address !== ADMIN_HOME) query.set(RETURN_ADDRESS_PARAM, address);
  const carried = query.toString();
  return carried ? `${LOGIN_PATH}?${carried}` : LOGIN_PATH;
}

export function signInAddressFromHere(): string {
  return signInAddress(window.location.pathname + window.location.search);
}

export function keepReturnAddress(asked: string | null | undefined): void {
  try {
    sessionStorage.setItem(KEPT_ADDRESS_KEY, returnAddress(asked));
  } catch {}
}

export function keptReturnAddress(): string | null {
  try {
    const kept = sessionStorage.getItem(KEPT_ADDRESS_KEY);
    return kept && returnAddress(kept);
  } catch {
    return null;
  }
}

export function takeReturnAddress(): string | null {
  const kept = keptReturnAddress();
  try {
    sessionStorage.removeItem(KEPT_ADDRESS_KEY);
  } catch {}
  return kept;
}
