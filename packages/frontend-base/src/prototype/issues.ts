import fixtures0_0 from "./noticket-94-design/fixtures/queue.json";
import manifest0 from "./noticket-94-design/prototype.json";

type Issue = {
  manifest: {
    screens: {
      name: string;
      states: {
        name: string;
        route: string;
        fixtures: string;
        setup?: string[];
      }[];
    }[];
  };
  fixtures: Record<string, Record<string, unknown>>;
};

const issues: Issue[] = [
  {
    manifest: manifest0,
    fixtures: {
      queue: fixtures0_0,
    },
  },
];

export default issues;
