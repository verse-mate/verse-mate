import { NotFoundError } from "../../common/errors";
import type { db } from "../../shared/shared.plugin";
import { commentAudience } from "../comments/comment-audience";
import {
  type PublicProfile,
  profileHidden,
  publicProfile,
} from "./public-profile";

export class BlocksService {
  constructor(private readonly db: db) {}

  private get conn() {
    return this.db.getOrCreateConnection();
  }

  async list(blockerId: string): Promise<PublicProfile[]> {
    const rows = await this.conn
      .selectFrom("user_blocks")
      .innerJoin("user", "user.id", "user_blocks.blocked_id")
      .select(["user.id", "firstName", "lastName", "imageSrc"])
      .select(profileHidden.as("hidden"))
      .where("blocker_id", "=", blockerId)
      .orderBy("user_blocks.created_at", "desc")
      .execute();
    return rows.map(publicProfile);
  }

  async block(blockerId: string, personId: string): Promise<void> {
    if (
      blockerId === personId ||
      !(await commentAudience().canSeePerson(this.conn, blockerId, personId))
    )
      throw new NotFoundError("There is no such person");
    await this.conn
      .insertInto("user_blocks")
      .values({ blocker_id: blockerId, blocked_id: personId })
      .onConflict((oc) => oc.doNothing())
      .execute();
  }

  async unblock(blockerId: string, personId: string): Promise<void> {
    await this.conn
      .deleteFrom("user_blocks")
      .where("blocker_id", "=", blockerId)
      .where("blocked_id", "=", personId)
      .execute();
  }
}
