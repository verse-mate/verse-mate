import { ForbiddenError } from "../../common/errors";
import type { db } from "../../shared/shared.plugin";
import { STAFF_NAME } from "../items/item-view";

interface RestrictedPerson {
  person: { id: string; name: string; email: string };
  by: string | null;
  at: string;
  about_you: boolean;
}

export interface Restricted {
  stopped: (RestrictedPerson & { reason: string })[];
  hidden: RestrictedPerson[];
}

type Row = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  by: string | null;
  created_at: Date;
};

const asPerson = (row: Row, staffId: string): RestrictedPerson => ({
  person: {
    id: row.id,
    name: `${row.firstName} ${row.lastName}`.trim(),
    email: row.email,
  },
  by: row.by,
  at: row.created_at.toISOString(),
  about_you: row.id === staffId,
});

const notAboutYourself = (personId: string, staffId: string) => {
  if (personId.toLowerCase() === staffId.toLowerCase())
    throw new ForbiddenError("Someone else on the team decides about you");
};

export class RestrictedService {
  constructor(private readonly db: db) {}

  private get conn() {
    return this.db.getOrCreateConnection();
  }

  async list(staffId: string): Promise<Restricted> {
    const stopped = await this.conn
      .selectFrom("comment_stops as s")
      .innerJoin("user as u", "u.id", "s.user_id")
      .leftJoin("user as staff", "staff.id", "s.stopped_by")
      .select(["u.id", "u.firstName", "u.lastName", "u.email"])
      .select(["s.created_at", "s.reason", STAFF_NAME.as("by")])
      .where("s.ended_at", "is", null)
      .orderBy("s.created_at", "desc")
      .execute();
    const hidden = await this.conn
      .selectFrom("hidden_profiles as h")
      .innerJoin("user as u", "u.id", "h.user_id")
      .leftJoin("user as staff", "staff.id", "h.hidden_by")
      .select(["u.id", "u.firstName", "u.lastName", "u.email"])
      .select(["h.created_at", STAFF_NAME.as("by")])
      .where("h.ended_at", "is", null)
      .orderBy("h.created_at", "desc")
      .execute();
    return {
      stopped: stopped.map((row) => ({
        ...asPerson(row, staffId),
        reason: row.reason,
      })),
      hidden: hidden.map((row) => asPerson(row, staffId)),
    };
  }

  async allow(personId: string, staffId: string): Promise<void> {
    notAboutYourself(personId, staffId);
    await this.conn
      .updateTable("comment_stops")
      .set({ ended_by: staffId, ended_at: new Date() })
      .where("user_id", "=", personId)
      .where("ended_at", "is", null)
      .execute();
  }

  async showAgain(personId: string, staffId: string): Promise<void> {
    notAboutYourself(personId, staffId);
    await this.conn
      .updateTable("hidden_profiles")
      .set({ ended_by: staffId, ended_at: new Date() })
      .where("user_id", "=", personId)
      .where("ended_at", "is", null)
      .execute();
  }
}
