import { api } from "backend-api";

export interface AdminFlag {
  key: string;
  description: string;
  enabled: boolean;
  rollout: number;
  declared: boolean;
  pinned_on: number;
  pinned_off: number;
  updated_by_email: string | null;
  updated_at: string;
}

export interface AdminPin {
  user_id: string;
  email: string;
  enabled: boolean;
  created_by_email: string | null;
  created_at: string;
}

export interface FlagChanges {
  enabled?: boolean;
  rollout?: number;
  description?: string;
}

const featuresApi = () => (api.admin as any).features;

const failed = (response: {
  error?: { value?: unknown } | null;
  status: number;
}) => {
  const message = (response.error?.value as { message?: string } | undefined)
    ?.message;
  throw new Error(message ?? `Request failed (${response.status})`);
};

export const getFlags = async (): Promise<AdminFlag[]> => {
  const response = await featuresApi().get();
  if (response.error) failed(response);
  return response.data as AdminFlag[];
};

export const updateFlag = async (key: string, changes: FlagChanges) => {
  const response = await featuresApi()[key].put(changes);
  if (response.error) failed(response);
};

export const deleteFlag = async (key: string) => {
  const response = await featuresApi()[key].delete();
  if (response.error) failed(response);
};

export const getPins = async (key: string): Promise<AdminPin[]> => {
  const response = await featuresApi()[key].overrides.get();
  if (response.error) failed(response);
  return response.data as AdminPin[];
};

export const pinAccount = async (
  key: string,
  email: string,
  enabled: boolean,
) => {
  const response = await featuresApi()[key].overrides.put({
    email,
    enabled,
  });
  if (response.error) failed(response);
};

export const unpinAccount = async (key: string, userId: string) => {
  const response = await featuresApi()[key].overrides[userId].delete();
  if (response.error) failed(response);
};
