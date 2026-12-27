/**
 * SSO Utility Functions
 *
 * Helper functions for SSO OAuth flows including URL building
 * and configuration management.
 */

import { createHash } from "node:crypto";
import { clientIp } from "../../common/client-ip";

// OAuth state TTL in seconds (10 minutes)
export const SSO_STATE_TTL = 600;

export const SSO_EXCHANGE_CODE_TTL = 60;

const SSO_CHALLENGE_FORMAT = /^[A-Za-z0-9_-]{43}$/;

export function isSSOChallenge(value: unknown): value is string {
  return typeof value === "string" && SSO_CHALLENGE_FORMAT.test(value);
}

export function ssoChallengeOf(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/**
 * SSO configuration interface
 */
export interface SSOConfig {
  backendUrl: string;
  frontendUrl: string;
  googleClientId: string;
  appleWebClientId: string;
}

export function appleWebClientId(): string {
  return process.env.APPLE_WEB_CLIENT_ID || process.env.APPLE_CLIENT_ID || "";
}

/**
 * Get environment configuration for SSO
 * These are read at runtime to allow tests to set up environment variables
 */
export function getSSOConfig(): SSOConfig {
  return {
    backendUrl: process.env.BACKEND_URL ?? "http://localhost:3001",
    frontendUrl: process.env.FRONTEND_URL ?? "http://localhost:3000",
    googleClientId: process.env.GOOGLE_CLIENT_ID ?? "",
    appleWebClientId: appleWebClientId(),
  };
}

export function appleRedirectUri(): string {
  return `${getSSOConfig().backendUrl}/auth/sso/apple/callback`;
}

/**
 * Generate Google OAuth authorization URL
 *
 * @param state - CSRF protection state parameter
 * @returns Full Google OAuth authorization URL
 */
export function buildGoogleOAuthUrl(state: string): string {
  const config = getSSOConfig();
  const params = new URLSearchParams({
    client_id: config.googleClientId,
    redirect_uri: `${config.backendUrl}/auth/sso/google/callback`,
    response_type: "code",
    scope: "openid email profile",
    access_type: "offline",
    state,
    prompt: "select_account",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

/**
 * Generate Apple OAuth authorization URL
 *
 * @param state - CSRF protection state parameter
 * @returns Full Apple OAuth authorization URL
 */
export function buildAppleOAuthUrl(state: string): string {
  const config = getSSOConfig();
  const params = new URLSearchParams({
    client_id: config.appleWebClientId,
    redirect_uri: appleRedirectUri(),
    response_type: "code",
    scope: "name email",
    response_mode: "form_post", // Apple uses form_post by default
    state,
  });
  return `https://appleid.apple.com/auth/authorize?${params.toString()}`;
}

export interface FrontendCallbackParams {
  code?: string;
  error?: string;
  errorDescription?: string;
}

function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    const web = parsed.protocol === "https:" || parsed.protocol === "http:";
    return web && parsed.origin !== "null" ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

export function ssoReturnOrigin(requested: unknown): string | undefined {
  const admin = originOf(process.env.ADMIN_URL);
  return admin !== undefined && requested === admin ? admin : undefined;
}

export function buildFrontendCallbackUrl(
  provider: "google" | "apple",
  params: FrontendCallbackParams,
  returnOrigin?: unknown,
): string {
  const config = getSSOConfig();
  const appUrl = ssoReturnOrigin(returnOrigin) ?? config.frontendUrl;
  const searchParams = new URLSearchParams();

  if (params.code) {
    searchParams.set("code", params.code);
  }
  if (params.error) {
    searchParams.set("error", params.error);
  }
  if (params.errorDescription) {
    searchParams.set("error_description", params.errorDescription);
  }

  return `${appUrl}/auth/callback/${provider}?${searchParams.toString()}`;
}

/**
 * Create a redirect Response object
 *
 * @param url - The URL to redirect to
 * @returns A Response object with 302 status and Location header
 */
export function createRedirectResponse(url: string): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: url },
  });
}

export function extractClientIp(
  request: Request,
  server?: Parameters<typeof clientIp>[1],
): string | undefined {
  const ip = clientIp(request, server);
  return ip === "unknown" ? undefined : ip;
}
