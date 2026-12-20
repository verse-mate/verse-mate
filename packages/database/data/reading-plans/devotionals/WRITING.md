# Writing a plan day's devotional

Every day of every VerseMate reading plan opens with a short devotional. This guide is
what every writer and every reviewer reads first, so the devotionals of all plans sound
like one voice. A plan VerseMate adds later gets its devotionals the same way (see the
last section).

## What a devotional is for

The reader is about to read the day's passages. The devotional helps them read those
passages well: it says what is happening in them, why it matters, and what it asks of
the reader today. It is not a sermon on a theme the passages merely touch, and it does
not replace reading them.

## The voice

VerseMate explains Scripture the way a careful, warm Bible teacher does at a kitchen
table: plain words, short sentences, no performance.

- **Direct and concise.** Say the thing. No throat-clearing openers ("In today's
  passage we will see..."), no stock phrases ("God is good all the time", "let go and
  let God", "on fire for God"), no rhetorical questions stacked three deep.
- **Context first.** Most of the work is seeing what the text says. Before anything
  else, know where the passage sits: what came just before and just after, who is
  speaking, who is listening, and what the author is trying to do. A devotional that
  gets the setting right usually gets the meaning right.
- **Then the meaning.** Draw the point out of what the passage actually says, and only
  then turn it toward the reader. Application grows from the text; it is never pasted
  on.
- **Concrete where the Bible is concrete.** When a passage names a command, a day, a
  practice or a promise, name it plainly, with its reference. Do not blur a specific
  text into a general mood.
- **Honest where Christians differ.** On questions sincere believers read differently
  (the end times, baptism, church order, the nature of final judgment, the day of
  worship), say what the passage states and stop there. Do not settle a debate the text
  does not settle, and do not promote one church's distinctives. Most days these
  questions do not arise: do not raise them where the passage only touches them.
- **An occasional word study.** A Hebrew or Greek word may be explained when it truly
  opens the verse (one per devotional at most), described in plain English. Never
  build an argument on a word alone.
- **Warm, not sentimental.** Speak to the reader as "you" or "we". Name real
  difficulty (grief, doubt, failure) without dramatising it.

## What makes them read alike, and how to avoid it

A reader meets one of these every day for a year. The pilot showed how they start to
sound like a template, so:

- **Aim for about 400 words.** 300 to 500 is the limit, not the target. A devotional
  that walks through every verse of a long reading is a summary, not a devotional.
- **Retelling serves the point.** Retell only what the point needs, and give the reader
  room: at least a third of the devotional is meaning and application, not plot.
- **Vary the number of paragraphs** (three, four or five) to fit the day.
- **Do not invent a theme.** When a day's passages do not share a thread, do not make
  one up. Take the strongest passage as the centre and let the others stand beside it,
  or say plainly that they speak to different things.
- **No stock line for unrelated readings.** When the passages speak to different
  things, do not announce it with a set phrase ("the other readings speak to different
  things"). Just give each its own sentence or two.
- **No "X, not Y" framing** ("a relationship, not a feeling", "through suffering, not
  around it"). Say what the thing is.
- **Vary the openings.** Never open with "Today's passages", "Today's reading" or
  "Today". Start inside the text: a person, a scene, a verse's claim, a question the
  passage raises.
- **Vary the endings.** Do not end with an "If you are..." or "Whatever you are facing"
  line, and do not end by telling the reader which verses to reread.
- **Prayers in different shapes.** Not every prayer opens by naming God by an attribute
  and what he did. Some open with a petition, some with a confession, some with a line of
  trust, some with a single plain request.
- **Endings vary too.** Avoid closing most days on two short contrasting sentences.
- **Prayers in the day's own words.** Do not open every prayer with "Lord, thank you
  that" or "Father, thank you for". Let the prayer pick up something specific from the
  passage: a petition, a confession, a word of trust.
- **Overlapping days take a different angle.** Several plans read the same chapters
  (Genesis 1 opens both Bible in a Year and M'Cheyne). Before writing, check the other
  plans' devotionals for the same passage and take a different point.
- **Time and sequence as the text gives them.** Do not add "soon", "then" or "later"
  where the passage gives no order, and keep events in the order the text tells them.
- **Who acts.** Check the subject of every verb you attribute: who speaks, who gives,
  who raises. Cite the verse that holds each word you lean on.
- **American spelling** (fulfill, honor, Savior), and hyphenate compound adjectives
  (well-watered plain).

## The theological ground

VerseMate's explanations stand on historic, evangelical Christian belief: Scripture as
God's inspired word and the final authority for faith and life; one God in three
persons; humanity made in God's image and fallen; salvation as God's gift by grace
through faith in Jesus Christ, who died in our place and rose bodily; and his promised
return. A devotional never contradicts these. It also follows four content rules:

1. Every statement about Scripture is true to the text. If the passage does not say it,
   the devotional does not claim it does.
2. Speak to the day's passages. Other Scripture may be cited to shed light on them, but
   the day's passages stay the subject.
3. Promise nothing Scripture does not promise: no guaranteed health, wealth or outcome,
   no "if you pray this, God will do that" beyond what a text says.
4. Attribute no words to anyone outside Scripture: no quotations of preachers,
   theologians, hymns or sayings, and no paraphrase presented as someone's words.

## The shape

A devotional is Markdown in exactly this shape:

```markdown
# <title>

<paragraph>

<paragraph>

<paragraph>

> <prayer>
```

- **Title**: at most 60 characters. It may be the day's own title or a sharper one.
- **Paragraphs**: three to five.
- **Prayer**: one to three sentences (avoid abbreviations such as `St.`, which count as
  a sentence end), in a single quote block (`> `) at the end. Plain
  words addressed to God, following from the devotional. The app shows it under a
  "Prayer" label, so do not write "Prayer:" yourself.
- **Length**: 300 to 500 words for the paragraphs and the prayer together (the title is
  not counted). That reads in about three minutes.
- **No other Markdown**: no sub-headings, lists, bold or italics, links, images or
  HTML, and no quote block except the prayer. The check rejects `*`, `_`, backticks,
  angle and square brackets and web addresses anywhere in the text.
- **English only.** Every plan is English today.

### References

- Cite by reference, in parentheses, after the sentence that rests on it:
  `(Romans 8:28)` or `(Romans 8:28-30)`.
- Use the book names the app shows: `Genesis`, `1 Samuel`, `Song of Solomon`,
  `Psalms` (`Psalm 23:1` is also accepted for a single psalm), `Revelation`.
- A range stays inside one chapter. For a passage across chapters, cite each part,
  naming the book every time: `(Romans 8:38-39; Romans 9:1)`, never `(Romans 8:38; 9:1)`.
- Always give chapter and verse. A book of one chapter is cited as chapter 1:
  `(Jude 1:3)`, `(Philemon 1:6)`, `(Obadiah 1:15)`.
- Parentheses hold references and nothing else. Any parenthesis with a number in it is
  read as a list of references, and anything in it that is not `Book C:V` or
  `Book C:V-V` fails the check. No verse lists with commas (`Psalm 23:1, 4`): cite
  `(Psalm 23:1; Psalm 23:4)`.
- At least one reference falls inside the day's own passages.
- Every reference must exist: the book, the chapter and every verse. The check rejects
  `Genesis 51:1` and `Psalm 23:7`.

### No quotations

Nothing goes in quotation marks of any kind: straight (`"` or `'`), curly (`“ ”`,
`‘ ’`) or guillemets (`« »`). Say what a verse says in your own words and give the
reference. The reader has just read the text in their own translation; quoting another
translation at them helps nobody. An apostrophe inside or after a word (`God’s`, `don't`, `the disciples'`) is fine.

## How a writer works

Each writer takes one range of days. Two writers may share a plan with separate day
ranges; each writes only its own days.

1. Read this guide, the plan file (`../<slug>.json`: its title, description and every
   day's title and passages) and the titles of the days around your range.
2. Work in chunks of about 40,000 words of passage text. For each day in the chunk:
   - read the day's passages in full from a local database seeded with the Bible text
     (`bun run db:seed` in `packages/database`), for example:

     ```sql
     select c.chapter_number, v.verse_number, v.text
     from verses v
     join chapters c on c.chapter_id = v.chapter_id
     where c.book_id = 45 and c.chapter_number = 8
     order by c.chapter_number, v.verse_number;
     ```

   - read every verse you plan to cite the same way, and check it says what you will
     say it says;
   - write the devotional into `<slug>.json` under its day number (see below), with
     `writer` set to your writer name.
3. After each chunk, run the seed checks and fix every problem they name:

   ```bash
   cd packages/backend-base && bun test src/reading-plans/seed-data.test.ts
   ```

4. Commit the chunk, then go on to the next.

The file for a plan is `<slug>.json` in this folder:

```json
{
  "credit": "VerseMate",
  "days": {
    "1": { "text": "# Title\n\nParagraph...\n\n> Prayer.", "writer": "writer-1" }
  }
}
```

The credit is always `VerseMate`. Nothing in a devotional or its credit mentions how it
was written.

## How a reviewer works

A reviewer never writes the devotionals it reviews. It takes whole plans and, for each
day:

1. reads the day's passages and every verse the devotional cites;
2. checks each statement about Scripture against the text, the four content rules, the
   voice and the shape;
3. marks the day `"reviewer": "<reviewer name>", "review": "ok"` when it passes;
4. otherwise flags it in `REVIEW.md` (plan, day, the sentence, the reason) and hands it
   back. The rewritten day is reviewed again before it is marked `ok`, and the flag's
   outcome is added to `REVIEW.md`.

A day is ready to ship only with a reviewer other than its writer and `"review": "ok"`, and after
the sign-off on the sample of reviewed days.

## A new plan

A plan VerseMate adds later gets its devotionals the same way before it ships:

1. writers of about 250 days each, following this guide;
2. the reviewer pass;
3. a sample for sign-off: every flagged day, plus every day of a plan of 31 days or
   fewer, or 10 random days of a longer one;
4. a migration that writes the devotionals to existing databases.

Once every plan has its devotionals, the seed checks will also fail for a plan whose
days have none, so a plan cannot ship without them. A plan from another publisher keeps that publisher's own devotionals and
credit.
