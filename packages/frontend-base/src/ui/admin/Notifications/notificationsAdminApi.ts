import { api } from "backend-api";

export interface Broadcast {
  title: string;
  body: string;
  deepLink?: string;
}

export interface BroadcastResult {
  recipientCount: number;
  pruned: number;
}

const notificationsApi = () => (api.admin as any).notifications;

export const getDeviceCount = async (): Promise<number> => {
  const { data, error } = await notificationsApi()["recipient-count"].get();
  if (error) throw error;
  return data.count;
};

export const sendBroadcast = (
  broadcast: Broadcast,
): Promise<{ data: BroadcastResult; error: unknown }> =>
  notificationsApi().broadcast.post(broadcast);
