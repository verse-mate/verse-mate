import manifest0 from "./noticket-94-design/prototype.json";
import fixtures0_0 from "./noticket-94-design/fixtures/again.json";
import fixtures0_1 from "./noticket-94-design/fixtures/decided.json";
import fixtures0_2 from "./noticket-94-design/fixtures/decided-again.json";
import fixtures0_3 from "./noticket-94-design/fixtures/deleted.json";
import fixtures0_4 from "./noticket-94-design/fixtures/empty.json";
import fixtures0_5 from "./noticket-94-design/fixtures/failed.json";
import fixtures0_6 from "./noticket-94-design/fixtures/flags.json";
import fixtures0_7 from "./noticket-94-design/fixtures/hidden.json";
import fixtures0_8 from "./noticket-94-design/fixtures/load-error.json";
import fixtures0_9 from "./noticket-94-design/fixtures/notifications.json";
import fixtures0_10 from "./noticket-94-design/fixtures/queue.json";
import fixtures0_11 from "./noticket-94-design/fixtures/restricted.json";
import fixtures0_12 from "./noticket-94-design/fixtures/restricted-empty.json";
import fixtures0_13 from "./noticket-94-design/fixtures/rewritten.json";
import fixtures0_14 from "./noticket-94-design/fixtures/taken.json";
import fixtures0_15 from "./noticket-94-design/fixtures/users.json";

type Issue = {
  manifest: { screens: { name: string; states: { name: string; route: string; fixtures: string; setup?: string[] }[] }[] };
  fixtures: Record<string, Record<string, unknown>>;
};

const issues: Issue[] = [
  {
    manifest: manifest0,
    fixtures: {
      "again": fixtures0_0,
      "decided": fixtures0_1,
      "decided-again": fixtures0_2,
      "deleted": fixtures0_3,
      "empty": fixtures0_4,
      "failed": fixtures0_5,
      "flags": fixtures0_6,
      "hidden": fixtures0_7,
      "load-error": fixtures0_8,
      "notifications": fixtures0_9,
      "queue": fixtures0_10,
      "restricted": fixtures0_11,
      "restricted-empty": fixtures0_12,
      "rewritten": fixtures0_13,
      "taken": fixtures0_14,
      "users": fixtures0_15,
    },
  },
];

export default issues;
