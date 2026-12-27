type Words = {
  someone: string;
  joined: (name: string) => string;
  read: (name: string, day: number) => string;
  wrote: (name: string, day: number) => string;
};

const ENGLISH: Words = {
  someone: "A VerseMate reader",
  joined: (name) => `${name} joined you`,
  read: (name, day) => `${name} read Day ${day}`,
  wrote: (name, day) => `${name} wrote about Day ${day}`,
};

const WORDS: Record<string, Words> = {
  en: ENGLISH,
  de: {
    someone: "Jemand bei VerseMate",
    joined: (name) => `${name} liest jetzt mit dir`,
    read: (name, day) => `${name} hat Tag ${day} gelesen`,
    wrote: (name, day) => `${name} hat über Tag ${day} geschrieben`,
  },
  es: {
    someone: "Alguien en VerseMate",
    joined: (name) => `${name} ahora lee contigo`,
    read: (name, day) => `${name} leyó el día ${day}`,
    wrote: (name, day) => `${name} escribió sobre el día ${day}`,
  },
  fr: {
    someone: "Quelqu’un sur VerseMate",
    joined: (name) => `${name} lit maintenant avec vous`,
    read: (name, day) => `${name} a lu le jour ${day}`,
    wrote: (name, day) => `${name} a écrit sur le jour ${day}`,
  },
  pt: {
    someone: "Alguém no VerseMate",
    joined: (name) => `${name} agora lê com você`,
    read: (name, day) => `${name} leu o dia ${day}`,
    wrote: (name, day) => `${name} escreveu sobre o dia ${day}`,
  },
};

export type Happening =
  | { kind: "joined" }
  | { kind: "read" | "wrote"; day: number };

export function noticeText(
  language: string | null,
  name: string | null,
  happening: Happening,
): string {
  const code = (language ?? "en").trim().toLowerCase().split(/[-_]/)[0];
  const words = WORDS[code] ?? ENGLISH;
  const who = name?.trim() || words.someone;
  return happening.kind === "joined"
    ? words.joined(who)
    : words[happening.kind](who, happening.day);
}
