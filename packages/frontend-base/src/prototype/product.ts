export type ProductBoot = {
  apiBase: (origin: string) => string;
  writeSession: (write: (key: string, value: string) => void) => void;
  shellFixtures: Record<string, unknown>;
  patchWeb?: () => void;
};

const SESSION_COOKIES = ["accessToken", "refreshToken"];

export const product: ProductBoot = {
  apiBase: () => "https://api.versemate.org",
  patchWeb: () => {
    for (const name of SESSION_COOKIES)
      document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  },
  writeSession: () => {
    document.cookie = "accessToken=prototype-session; path=/; SameSite=Lax";
  },
  shellFixtures: {
    "GET /auth/session": {
      id: "staff-prototype",
      email: "sam.ortiz@example.com",
      firstName: "Sam",
      lastName: "Ortiz",
      hasPassword: true,
      preferred_language: "en",
      imageSrc: null,
      is_admin: true,
      pendingEmail: null,
    },
  },
};
