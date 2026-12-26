import { faker } from "@faker-js/faker";
import shared from "../shared/shared.plugin";

export const conn = shared.store.db.getOrCreateConnection();

let people: string[] = [];

export async function person(
  fields: {
    firstName?: string;
    lastName?: string;
    is_admin?: boolean;
    imageSrc?: string;
    password?: string;
  } = {},
) {
  const row = await conn
    .insertInto("user")
    .values({
      email: `moderation-${faker.string.uuid()}@example.test`,
      firstName: "Reader",
      lastName: "Test",
      emailVerified: true,
      ...fields,
    })
    .returning(["id", "email", "firstName", "lastName"])
    .executeTakeFirstOrThrow();
  people.push(row.id);
  return row;
}

export async function forgetPeople() {
  if (people.length === 0) return;
  await conn
    .deleteFrom("moderation_items")
    .where((eb) =>
      eb.or([
        eb("subject_id", "in", people),
        eb("kept_email", "like", "moderation-%@example.test"),
      ]),
    )
    .execute();
  await conn.deleteFrom("user").where("id", "in", people).execute();
  people = [];
}
