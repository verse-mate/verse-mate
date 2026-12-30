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

const read = async <T>(request: Promise<{ data: T; error: unknown }>) => {
  const { data, error } = await request;
  if (error) throw error;
  return data;
};

export const getFlags = () => read<AdminFlag[]>(featuresApi().get());

export const getPins = (key: string) =>
  read<AdminPin[]>(featuresApi()[key].overrides.get());

export const updateFlag = (key: string, changes: FlagChanges) =>
  featuresApi()[key].put(changes);

export const deleteFlag = (key: string) => featuresApi()[key].delete();

export const pinAccount = (key: string, email: string, enabled: boolean) =>
  featuresApi()[key].overrides.put({ email, enabled });

export const unpinAccount = (key: string, userId: string) =>
  featuresApi()[key].overrides[userId].delete();
