# Translating a plan day's devotional

The English devotionals are written to the guide in `../devotionals/WRITING.md`. This is
the guide for saying them in another language. The first part holds for every language; each
language adds its own section at the end.

## What a translation is

A reader opens the day in their own language and gets the same devotional an English reader
gets: the same point, reached by the same steps, with the same question at the end. It reads
as if someone had written it in that language.

- **Translate the thought.** Read the whole devotional first and know its one point.
  Then say each paragraph the way a careful, warm Bible teacher would say it aloud in your
  language. Change the order of a sentence, split it or join two when your language asks for it.
- **Keep the paragraphs.** The same number, in the same order, each doing the same work.
- **Add nothing, drop nothing.** No new example, no explanation, no softened warning. A
  claim about Scripture stays exactly as wide as the English makes it: "some", "often" and
  "perhaps" are there because a reviewer checked them.
- **Everyday scenes stay everyday.** A detail that is only American (a unit of
  measure, a food, a school year, an idiom) becomes the ordinary thing a reader of your
  language knows. The scene and its point stay.
- **An idiom is replaced, not translated.** If your language has no saying for it, say plainly
  what it means.
- **The title is a title.** At most 60 characters, natural in your language, naming the same
  idea. It does not have to follow the English words.
- **Read it back without the English.** If a sentence makes you guess the English behind it,
  write it again.

## What stays the same as the English

- **The shape:** one `#` title, three to five paragraphs, one closing question in a `> `
  block. No other Markdown, no prayer, no author with a life story, no Bible version named.
- **The references.** Every passage the English cites is cited, and no other, with the
  same chapter and verse numbers, even where a Bible in your language numbers a verse
  differently. Use the book names the app shows in your language (`PLAN_LANGUAGES`). In parentheses:
  `(Book C:V)` or `(Book C:V-V)`, joined by `; `, naming the book every time and with
  no dot after a book's number (`1 Samuel`). A passage
  the English names in its sentence is named in yours: "Romans 5" is `Romanos 5`, with the
  name and number together. You may move a reference between the sentence and parentheses, never to another
  paragraph.
- **The ground:** the content rules and the theology of `WRITING.md`. Where Christians differ,
  your words leave open what the English leaves open.
- **The credit** is `VerseMate`. Nothing in a text says that it was translated or how.

## Quoting Scripture

Each language has one Bible for quotes, in the public domain, pinned by the hash of its file
in `<language>/bible.json`. That file also holds the verses the devotionals quote, so the check
compares every phrase without a download.

- A phrase in quotation marks is **word for word** from the verse its sentence cites. Only
  the capital that opens it and the punctuation around it may change. At most 12 words, at
  most three phrases a day.
- **When that Bible carries the words the English leans on, quote it.** Look for the shortest
  phrase that holds the point.
- **When it does not, say it in your own words**, without quotation marks. Never bend a quote to
  fit and never quote another version, from memory or otherwise.
- The point must survive. If the paragraph turns on a word that Bible does not use, turn it on
  what the verse does say in your language, without claiming more than the verse.
- **That Bible is for quotes, not the judge of what a passage says.** Readers open the day in
  their own Bible. Where it tells a detail differently from the English text (a "weaned child" that
  becomes a child at the breast, a voice from the throne or from heaven), do not follow it alone into
  the new detail. Keep the English detail when other Bibles in your language have it, or say
  what holds in both ("como un niño con su madre").
  The same goes for its single words: outside quotation marks, "torre alta" for a refuge,
  "afligido" for contrite or "fiel" for righteous are that Bible speaking, not the passage.
- Do not lift another version's well-known wording into your own words.
- Quotation marks are straight double ones (`"`), only around Scripture. No other kind, and
  none for emphasis or for a title.
- A phrase may not carry a quotation mark of its own inside it. Choose a part of the verse without one.

## The record

Devotionals are in `<language>/devotionals/<slug>.json`:

```json
{
  "credit": "VerseMate",
  "days": {
    "1": {
      "text": "# ...",
      "made_from": "<fingerprint of the English text>",
      "translator": "translator-1",
      "reviewer": "reviewer-1",
      "review": "ok"
    }
  }
}
```

`made_from` is what finds the translations an English correction leaves behind. When the English
of a day changes, its translations are corrected, or confirmed by a reviewer as still right, in the
same release.

After the texts of a plan are in, keep the verses they quote:

```bash
cd packages/backend-base && bun run plans:keep-verses <language> <the pinned file>
```

Then run the check:

```bash
cd packages/backend-base && bun test src/reading-plans/translated-devotional.test.ts
```

## How a reviewer works

A reviewer translated none of what it reads. For each day it reads the English, the translation and the
cited verses in both languages, and asks:

1. Does it say what the English says: the point, every claim, every hedge, the question?
2. Is every statement about Scripture true to the verse as a reader of this language will read it?
3. Does it read as written in this language? Read it once without looking at the English.
4. Is each quote the right phrase, and does each sentence that stopped quoting still make its point?
5. Would it hurt someone in grief, in a harmful home or childless, where the English would not?

A day that passes gets `"reviewer"` and `"review": "ok"`. One that does not gets a row in
`<language>/REVIEW.md` (plan, day, the sentence, the reason), is rewritten, and is read again by
someone who did not write the new words; the row then says what was done. A line you would only
word differently is not a flag.

## Release

A plan's devotionals go out whole, in a migration that writes them (`publishDevotionals`). A
correction is a new migration that writes them again. Either one also updates
`TRANSLATIONS_HASH_AT_MIGRATION` in `translations.test.ts`. Taking them back
(`takeBackDevotionals`) returns readers to English and touches nobody's
progress. The plan's file stays in the repo: the migration that published it reads it.

## Another language

1. Its 66 book names, its singular of Psalms and its word for the devotional, in `PLAN_LANGUAGES`.
2. Its Bible for quotes: public domain at the source, with the page's words, the date it was
   read and the file's hash in `<language>/bible.json`.
3. Its rules for the check, in `DEVOTIONAL_LANGUAGES`: length, how a question opens, the marks and words it refuses.
4. Its section below.

## Spanish

For readers across Latin America, Spain and the United States.

- **"Tú", always.** Never "usted", never "vosotros". The plural is "ustedes", and most
  sentences need no plural: "we" is "nosotros", used where the English uses it.
- **Neutral words.** Prefer the word understood everywhere (avoid the car when you can: "de
  camino al trabajo"; when the scene needs it, "auto", because "carro" is the wagon or chariot of the Bible). No regional slang and no Spain-only past ("has visto esta mañana" for "viste").
- **150 to 300 words** in the paragraphs. Spanish runs longer; most days land near 220.
- **Leave the subject out** where the verb carries it. Repeating "él", "ella" and "ellos" is the
  first sign of a translation. When the sentence before had another subject, name this one: a verb alone
  belongs to the last person mentioned.
- **Watch these English habits:** strings of gerunds ("orando y esperando" at the start of a clause),
  the passive ("fue dado por"), "su" with no clear owner, "tu" on every noun ("levanta la mano", not
  "tu mano"), adjectives before the noun, a possessive or an article copied over, "es que" fillers, and
  the staccato of very short sentences three in a row.
- **The question** opens with `¿` and ends with `?`, one sentence: `> ¿Qué harías hoy si...?`. When
  a clause comes first, it goes inside the marks.
- **God.** "Dios", "el Señor", "Jesús", "el Espíritu Santo", "Cristo". Pronouns for God are lower case
  ("él", "su"), as in English. "The LORD" is "el Señor".
- **Names of people and places** are the ones of the Spanish Bible for quotes; look them up in the cited
  verse, never from memory (Santiago, Jacob, Ezequías, Belén).
- **Church words** are the common ones across evangelical churches: "gracia", "perdón", "arrepentirse",
  "evangelio", "la cruz", "creyente". "Devotional" is "devocional".
- **Inclusive where the English is.** "People" is "la gente" or "las personas"; "brothers and sisters" is
  "hermanos". Avoid an adjective that fixes the reader's gender when another word does the work
  ("si te sientes sin fuerzas" for "si estás cansado").
- **No dashes as punctuation.** A comma, a colon or a full stop.
- **Titles** take a capital only on the first word and names.
- **What reviews kept finding.** Look for these before you hand a day over:
  - An English shape in Spanish words: "encontraron ningún cuerpo" (say "no encontraron el cuerpo"), "la hora
    será fácil" for an easy hour, "muy de cerca" for close together, "dar lugar a" for making room.
  - A first sentence that can be read two ways: "cuenta" (tells or counts), "que viste" (wears or you
    saw), a time that may belong to either verb. Put the time first and name the thing.
  - "Cada uno", "lo", "eso" or "su" far from what they stand for.
  - A single word taken from the Bible for quotes: its "fiel", "afligido", "torre alta", "pretorio" where the English
    says righteous, contrite, fortress, palace guard.
  - A claim that moved: "no tienen límites" for "never fail", "las primeras mujeres que" for "the
    women were the first to".
  - "Tienda" alone, heard as a shop. Say "tienda de campaña" or "carpa" the first time.
  - A question that makes the reader a man: "ocupado", "cansado", "solo".
  - A word cut off from the one it belongs to, so the reader joins it to the wrong one. Keep them side by side.
  - "Whose" questions in English order: "¿La fe de quién te ha animado?" Start with the person: "¿Quién te ha
    animado con su fe?"
  - A quote that breaks the sentence around it. Read aloud through the quotation marks: person, tense and mood must
    hold. If they do not, choose other words of the verse or say it without a quote.
  - A closing question that has to be read twice. Put it in the order someone would ask it aloud.
  - A closing question made shorter that asks something else. It points at the same thing as the English: a yes or
    no question stays one, a temptation stays a temptation, a contrast stays. Two clauses are better than a lost point.
- **Seasons and doctrine.** "El Adviento" takes its article. "Justify" is "justificar"; "hacer justo" takes a side
  the English leaves open.
