import {
  AudioLines,
  Bell,
  BookOpen,
  Flag,
  FlaskConical,
  Highlighter,
  Layers,
  type LucideIcon,
  MessageSquareText,
  RefreshCw,
  ShieldAlert,
  Sun,
  Tags,
  Users,
} from "lucide-react";

export interface AdminSection {
  slug: string;
  name: string;
  Icon: LucideIcon;
}

export const SECTION_GROUPS: { name: string; sections: AdminSection[] }[] = [
  {
    name: "Readers",
    sections: [
      { slug: "moderation", name: "Moderation", Icon: ShieldAlert },
      { slug: "users", name: "Users", Icon: Users },
    ],
  },
  {
    name: "Content",
    sections: [
      { slug: "explanations", name: "Explanations", Icon: BookOpen },
      { slug: "topics", name: "Topics", Icon: Tags },
      { slug: "daily-verses", name: "Daily Verses", Icon: Sun },
      { slug: "auto-highlights", name: "Auto-Highlights", Icon: Highlighter },
      { slug: "audio", name: "Audio", Icon: AudioLines },
    ],
  },
  {
    name: "AI",
    sections: [
      { slug: "prompts", name: "Prompts", Icon: MessageSquareText },
      { slug: "playground", name: "Playground", Icon: FlaskConical },
      { slug: "batches", name: "Batches", Icon: Layers },
      { slug: "regeneration", name: "Regeneration", Icon: RefreshCw },
    ],
  },
  {
    name: "App",
    sections: [
      { slug: "notifications", name: "Notifications", Icon: Bell },
      { slug: "feature-flags", name: "Feature Flags", Icon: Flag },
    ],
  },
];

export const SECTIONS = SECTION_GROUPS.flatMap(({ sections }) => sections);

export const addressOf = ({ slug }: Pick<AdminSection, "slug">) =>
  `/admin/${slug}`;

export const FIRST_ADDRESS = addressOf(SECTIONS[0]);

export const nameOf = (slug: string) => {
  const section = SECTIONS.find((candidate) => candidate.slug === slug);
  if (!section) throw new Error(`The admin has no section "${slug}"`);
  return section.name;
};
