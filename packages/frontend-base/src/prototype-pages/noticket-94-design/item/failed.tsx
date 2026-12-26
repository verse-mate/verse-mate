import { Moderation } from "../../../prototype/noticket-94-design/moderation";

export default () => (
  <Moderation
    open="marcus"
    asked={{
      id: "remove",
      stop: true,
      reason: "Goes after Ana’s church in every conversation.",
      failed: true,
    }}
  />
);
