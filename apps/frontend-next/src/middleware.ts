import {
  ADMIN_HOME,
  LOGIN_PATH,
  RETURN_ADDRESS_PARAM,
  returnAddress,
  signInAddress,
} from "frontend-base/src/auth/return-address";
import { type NextRequest, NextResponse } from "next/server";
import { ACCESS_TOKEN_COOKIE } from "./lib/utils";

// Admin app — never cache HTML at the CDN. Overrides the default
// s-maxage=31536000 that OpenNext applies to statically prerendered routes.
const NO_STORE = "private, no-store";

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", NO_STORE);
  return response;
}

function isCallbackPath(pathname: string): boolean {
  return (
    pathname === "/auth/callback" || pathname.startsWith("/auth/callback/")
  );
}

function isPublicPath(pathname: string): boolean {
  return pathname === LOGIN_PATH || isCallbackPath(pathname);
}

function redirectTo(request: NextRequest, address: string): NextResponse {
  return withNoStore(
    NextResponse.redirect(new URL(address, request.nextUrl.href)),
  );
}

function openedAddress({ nextUrl }: NextRequest): string {
  return nextUrl.pathname === LOGIN_PATH
    ? returnAddress(nextUrl.searchParams.get(RETURN_ADDRESS_PARAM))
    : `${nextUrl.pathname}${nextUrl.search}`;
}

function redirectToLogin(request: NextRequest): NextResponse {
  return redirectTo(request, signInAddress(openedAddress(request)));
}

function redirectAdminRequired(request: NextRequest): NextResponse {
  const response = redirectTo(
    request,
    signInAddress(openedAddress(request), { error: "admin_required" }),
  );
  response.cookies.delete(ACCESS_TOKEN_COOKIE);
  return response;
}

async function fetchIsAdmin(accessToken: string): Promise<boolean | null> {
  const apiUrl = process.env.API_URL || "https://api.versemate.org";
  try {
    const res = await fetch(`${apiUrl}/user/me`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { is_admin?: boolean };
    return body.is_admin === true;
  } catch {
    return null;
  }
}

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const accessTokenCookie = request.cookies.get(ACCESS_TOKEN_COOKIE);
  const accessToken = accessTokenCookie?.value;

  if (isPublicPath(path)) {
    if (path === LOGIN_PATH && accessToken) {
      const isAdmin = await fetchIsAdmin(accessToken);
      if (isAdmin === true) {
        return redirectTo(request, openedAddress(request));
      }
      if (isAdmin === false) {
        return redirectAdminRequired(request);
      }
    }
    const response = withNoStore(NextResponse.next());
    if (isCallbackPath(path)) {
      response.headers.set("Referrer-Policy", "no-referrer");
    }
    return response;
  }

  if (!accessToken) {
    return redirectToLogin(request);
  }

  const isAdmin = await fetchIsAdmin(accessToken);

  if (isAdmin === null) {
    return redirectToLogin(request);
  }

  if (isAdmin !== true) {
    return redirectAdminRequired(request);
  }

  if (path === "/") {
    return redirectTo(request, ADMIN_HOME);
  }

  return withNoStore(NextResponse.next());
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|assets/logo|assets/fonts|icons|favicon.ico|sitemap.xml|robots.txt).*)",
  ],
};
