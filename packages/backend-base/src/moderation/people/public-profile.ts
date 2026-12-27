import { sql } from "database";

export interface PublicProfile {
  id: string;
  first_name: string | null;
  full_name: string | null;
  picture: string | null;
  hidden: boolean;
}

export const profileHidden = sql<boolean>`exists (
  select 1 from hidden_profiles h
  where h.user_id = "user".id and h.ended_at is null
)`;

export const publicProfile = ({
  id,
  firstName,
  lastName,
  imageSrc,
  hidden,
}: {
  id: string;
  firstName: string;
  lastName: string;
  imageSrc: string | null;
  hidden: boolean;
}): PublicProfile =>
  hidden
    ? { id, first_name: null, full_name: null, picture: null, hidden }
    : {
        id,
        first_name: firstName,
        full_name: `${firstName} ${lastName}`.trim(),
        picture: imageSrc,
        hidden,
      };

export const profileSeenBy = (
  viewerId: string | undefined,
  person: Parameters<typeof publicProfile>[0],
): PublicProfile & { you: boolean } => {
  const you = person.id === viewerId;
  return {
    ...publicProfile({ ...person, hidden: person.hidden && !you }),
    hidden: person.hidden,
    you,
  };
};
