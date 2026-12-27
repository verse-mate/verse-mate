import { api } from "backend-api";

export interface HighlightTheme {
  theme_id: number;
  name: string;
  color: string;
  description: string | null;
  priority: number;
  is_active: boolean;
  default_relevance_threshold: number;
}

export type ThemeChanges = Partial<
  Pick<HighlightTheme, "is_active" | "default_relevance_threshold">
>;

export interface ThemeOfUser {
  theme_id: number;
  theme_name: string;
  theme_color: string;
  is_enabled: boolean;
  relevance_threshold: number;
  admin_override: boolean;
  default_relevance_threshold: number;
}

export type ThemeOfUserChanges = Partial<
  Pick<ThemeOfUser, "is_enabled" | "relevance_threshold" | "admin_override">
>;

const adminApi = () => api.admin as any;
const enabledApi = () =>
  adminApi()["auto-highlight-settings"]["default-enabled"];

const read = async <T>(
  request: Promise<{ data: { data: T }; error: unknown }>,
) => {
  const { data, error } = await request;
  if (error) throw error;
  return data.data;
};

export const getThemes = () =>
  read<HighlightTheme[]>(adminApi()["highlight-themes"].all.get());

export const updateTheme = (id: number, changes: ThemeChanges) =>
  adminApi()["highlight-themes"][id].patch(changes);

export const getDefaultEnabled = async () =>
  (await read<{ default_enabled: boolean }>(enabledApi().get()))
    .default_enabled;

export const saveDefaultEnabled = (default_enabled: boolean) =>
  enabledApi().patch({ default_enabled });

export const getThemesOfUser = (userId: string) =>
  read<ThemeOfUser[]>(adminApi()["user-theme-preferences"][userId].get());

export const updateThemeOfUser = (
  userId: string,
  themeId: number,
  changes: ThemeOfUserChanges,
) => adminApi()["user-theme-preferences"][userId][themeId].patch(changes);
