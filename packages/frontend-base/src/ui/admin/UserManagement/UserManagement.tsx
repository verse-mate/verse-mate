"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "backend-api";
import { RefreshCw } from "lucide-react";
import { AdminButton } from "../frame/AdminButton";
import { Listing } from "../frame/Listing";
import { FollowedOutcome, refusedOr, useOutcome } from "../frame/Outcome";
import { PageAction } from "../frame/PageAction";
import { SectionPage } from "../frame/SectionPage";
import { dayOf } from "../frame/dates";
import parts from "../frame/parts.module.css";
import { nameOf as sectionName } from "../frame/sections";
import { useChange } from "../frame/useChange";
import { useIsPhone } from "../frame/useIsPhone";
import styles from "./UserManagement.module.css";

interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  is_admin: boolean;
  createdAt: string;
}

const USERS_KEY = ["admin-users"];

const readUsers = async () => {
  const { data, error } = await api.admin.users.get();
  if (error) throw error;
  return data as unknown as User[];
};

const saveAdmin = ({ id }: User, is_admin: boolean) =>
  (api.admin.user as any)[id]["admin-status"].patch({ is_admin });

const nameOf = ({ firstName, lastName }: User) => `${firstName} ${lastName}`;

const statusOf = ({ is_admin }: User) => (is_admin ? "Admin" : "Regular");

interface PeopleProps {
  people: User[];
  saving: boolean;
  onToggle: (user: User) => void;
}

const AdminAction = ({
  user,
  saving,
  onToggle,
}: Omit<PeopleProps, "people"> & { user: User }) => (
  <AdminButton
    kind="link"
    off={saving}
    aria-label={`${user.is_admin ? "Remove" : "Make"} admin: ${nameOf(user)}`}
    onClick={() => onToggle(user)}
  >
    {user.is_admin ? "Remove Admin" : "Make Admin"}
  </AdminButton>
);

const PeopleTable = ({ people, ...action }: PeopleProps) => (
  <table className={parts.table}>
    <thead>
      <tr>
        <th scope="col">Email</th>
        <th scope="col">Name</th>
        <th scope="col">Admin Status</th>
        <th scope="col">Created</th>
        <th scope="col" aria-label="Actions" />
      </tr>
    </thead>
    <tbody>
      {people.map((user) => (
        <tr key={user.id}>
          <td className={styles.email}>{user.email}</td>
          <td>{nameOf(user)}</td>
          <td className={user.is_admin ? styles.admin : undefined}>
            {statusOf(user)}
          </td>
          <td className={parts.number}>{dayOf(user.createdAt)}</td>
          <td className={parts.action}>
            <AdminAction user={user} {...action} />
          </td>
        </tr>
      ))}
    </tbody>
  </table>
);

const PeopleList = ({ people, ...action }: PeopleProps) => (
  <ul className={styles.people}>
    {people.map((user) => (
      <li key={user.id}>
        <div className={styles.facts}>
          <p className={styles.name}>{nameOf(user)}</p>
          <p className={parts.note}>{user.email}</p>
          <p className={parts.note}>
            {`${statusOf(user)}, created ${dayOf(user.createdAt)}`}
          </p>
        </div>
        <AdminAction user={user} {...action} />
      </li>
    ))}
  </ul>
);

export const UserManagement = () => {
  const People = useIsPhone() ? PeopleList : PeopleTable;
  const users = useQuery({ queryKey: USERS_KEY, queryFn: readUsers });
  const { attempt, ...told } = useOutcome();
  const { saving, change } = useChange<User[]>(attempt, USERS_KEY);

  const toggleAdmin = (user: User) => {
    const is_admin = !user.is_admin;
    const name = nameOf(user);
    change(
      () => saveAdmin(user, is_admin),
      {
        done: `${name} is ${is_admin ? "now" : "no longer"} an admin.`,
        failed: refusedOr(
          `Nothing changed for ${name}. Try again.`,
          `We couldn’t confirm the change for ${name}. Check it here before you try again.`,
        ),
      },
      (people) =>
        people.map((one) => (one.id === user.id ? { ...one, is_admin } : one)),
    );
  };

  return (
    <SectionPage
      title={sectionName("users")}
      action={
        <PageAction
          label="Refresh"
          Icon={RefreshCw}
          off={users.isFetching}
          onClick={() => users.refetch()}
        />
      }
    >
      <FollowedOutcome {...told} />
      <Listing
        what="the people"
        empty="Nobody has an account yet."
        items={users.data}
        failed={users.isError}
        onRetry={users.refetch}
      >
        {(people) => (
          <People people={people} saving={saving} onToggle={toggleAdmin} />
        )}
      </Listing>
    </SectionPage>
  );
};
