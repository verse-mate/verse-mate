import type { PosthogService } from "../shared/posthog.service";

const RELEASE = process.env.RELEASE?.slice(0, 8) || "dev";

type RecordEvent = (
  event: "api_request" | "server_runtime" | "job_run",
  properties: object,
) => void;

export const serverRecords = (
  posthog: Pick<PosthogService, "capture" | "isInitialized">,
) => ({
  enabled: () => posthog.isInitialized(),
  record: ((event, properties) => {
    if (!posthog.isInitialized()) return;
    try {
      posthog.capture({
        distinctId: "verse-mate-server",
        event,
        properties: {
          ...properties,
          release: RELEASE,
          surface: "server",
          $process_person_profile: false,
        },
      });
    } catch (error) {
      console.error(`[OBSERVABILITY] ${event} was not recorded:`, error);
    }
  }) as RecordEvent,
});
