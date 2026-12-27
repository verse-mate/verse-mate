import { api } from "backend-api";

export interface Topic {
  topic_id: string;
  name: string;
  description: string | null;
  category: string;
  sort_order: number | null;
  is_active: boolean;
}

export interface TopicInput {
  name: string;
  description: string | null;
  category: string;
  sort_order: number | null;
  is_active: boolean;
}

export const CATEGORIES = [
  { id: "EVENT", one: "Event", many: "Events", order: "Chronologically" },
  {
    id: "PROPHECY",
    one: "Prophecy",
    many: "Prophecies",
    order: "Chronologically",
  },
  { id: "PARABLE", one: "Parable", many: "Parables", order: "Chronologically" },
  { id: "THEME", one: "Theme", many: "Themes", order: "Alphabetically" },
];

const topicsApi = () => (api.admin as any).topics;

export const getTopics = async (): Promise<Topic[]> => {
  const { data, error } = await topicsApi().get();
  if (error) throw error;
  return data.topics;
};

export const createTopic = (topic: TopicInput) => topicsApi().post(topic);

export const updateTopic = (id: string, topic: TopicInput) =>
  topicsApi()[id].put(topic);

export const deleteTopic = (id: string) => topicsApi()[id].delete();

export interface Sorted {
  sortedCount?: number;
  total?: number;
}

export const sortTopics = (
  category: string,
): Promise<{ data: Sorted; error: unknown }> =>
  topicsApi()["sort-chronologically"].post({ category });

export interface TopicOfCategory {
  topic_id: string;
  name: string;
  description: string | null;
  sort_order: number | null;
}

export const getTopicsByCategory = async (
  category: string,
): Promise<TopicOfCategory[]> => {
  const { data, error } = await api.topics.search.get({ query: { category } });
  if (error) throw error;
  return data.topics;
};
