import { api } from "backend-api";

export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  is_admin: boolean;
  createdAt: string;
}

export const USERS_KEY = ["admin-users"];

export const getUsers = async () => {
  const { data, error } = await api.admin.users.get();
  if (error) throw error;
  return data as unknown as User[];
};

export const saveAdmin = ({ id }: User, is_admin: boolean) =>
  (api.admin.user as any)[id]["admin-status"].patch({ is_admin });

export const nameOf = ({ firstName, lastName }: User) =>
  `${firstName} ${lastName}`;
