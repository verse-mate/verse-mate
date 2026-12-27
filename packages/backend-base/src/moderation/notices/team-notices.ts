import { WebClient } from "@slack/web-api";
import type { db } from "../../shared/shared.plugin";
import type { ItemKind } from "../moderation.rules";

const HOUR = 60 * 60 * 1000;
const REMIND_AFTER_HOURS = { ordinary: 20, urgent: 2 };
const REMINDERS_AT_ONCE = 50;
const SLACK_TIMEOUT_MS = 10_000;

const WHAT: Record<ItemKind, string> = {
  refused: "a refused comment",
  help: "a comment where help was offered",
  reported_comment: "a reported comment",
  reported_person: "a report about a person",
};

interface Settings {
  token?: string;
  apiUrl?: string;
  channel?: string;
  adminUrl?: string;
}

const configured = (): Settings => ({
  token: process.env.SLACK_BOT_TOKEN,
  apiUrl: process.env.SLACK_API_URL || undefined,
  channel: process.env.SLACK_MODERATION_CHANNEL_ID,
  adminUrl: process.env.ADMIN_URL || "https://admin.versemate.org",
});

const capitalised = (text: string) => text[0].toUpperCase() + text.slice(1);

type Item = { kind: string; urgent: boolean };

const firstNotice = ({ kind, urgent }: Item) => {
  const waiting = `${WHAT[kind as ItemKind]} is waiting`;
  return urgent ? `Urgent: ${waiting}` : capitalised(waiting);
};

const secondNotice = ({ kind, urgent }: Item) => {
  const hours = REMIND_AFTER_HOURS[urgent ? "urgent" : "ordinary"];
  const waiting = `waiting for more than ${hours} hours: ${WHAT[kind as ItemKind]}`;
  return urgent ? `Urgent, ${waiting}` : capitalised(waiting);
};

export class TeamNotices {
  private readonly slack: WebClient;

  constructor(
    private readonly db: db,
    private readonly settings: Settings = configured(),
  ) {
    this.slack = new WebClient(settings.token, {
      slackApiUrl: settings.apiUrl,
      timeout: SLACK_TIMEOUT_MS,
      retryConfig: { retries: 0 },
    });
  }

  private get conn() {
    return this.db.getOrCreateConnection();
  }

  get hasChannel(): boolean {
    return Boolean(this.settings.channel);
  }

  async tell(itemId: string): Promise<void> {
    const item = await this.conn
      .selectFrom("moderation_items")
      .select(["kind", "urgent"])
      .where("id", "=", itemId)
      .where("decided_at", "is", null)
      .executeTakeFirst();
    if (item) await this.post(firstNotice(item));
  }

  async remind(now = new Date()): Promise<void> {
    if (!this.hasChannel) return;
    const hoursAgo = (hours: number) => new Date(now.getTime() - hours * HOUR);
    const late = await this.conn
      .selectFrom("moderation_items")
      .select(["id", "kind", "urgent"])
      .where("decided_at", "is", null)
      .where("reminded_at", "is", null)
      .where((eb) =>
        eb.or([
          eb.and([
            eb("urgent", "=", false),
            eb("opened_at", "<=", hoursAgo(REMIND_AFTER_HOURS.ordinary)),
          ]),
          eb("urgent_at", "<=", hoursAgo(REMIND_AFTER_HOURS.urgent)),
        ]),
      )
      .orderBy("urgent", "desc")
      .orderBy("opened_at")
      .limit(REMINDERS_AT_ONCE)
      .execute();
    for (const item of late) {
      await this.post(secondNotice(item));
      await this.conn
        .updateTable("moderation_items")
        .set({ reminded_at: now })
        .where("id", "=", item.id)
        .where("urgent", "=", item.urgent)
        .execute();
    }
  }

  private async post(words: string): Promise<void> {
    const { channel, adminUrl = "" } = this.settings;
    if (!channel) return;
    await this.slack.chat.postMessage({
      channel,
      text: `${words}. <${adminUrl.replace(/\/+$/, "")}/admin/moderation|Open the queue>`,
      unfurl_links: false,
    });
  }
}
