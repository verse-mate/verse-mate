# Writing a plan day's devotional

Every day of every VerseMate reading plan opens with a short devotional. This guide is
what every writer and every reviewer reads first, so the devotionals of all plans sound
like one voice. A plan VerseMate adds later gets its devotionals the same way (see the
last section).

## What a devotional is for

The reader is about to read the day's passages. The devotional gives them one thing to
think about while they read: a message drawn from the passages that turns toward their
own life. It is a reflection, not an explanation (Andy, 2026-12-20: "a message to make
you think"). It does not walk through the passages, summarize them or teach their
background, and it does not replace reading them.

A good one has a clear arc in about 200 words:

1. **One opening line that states the point.** A claim the passages make true, in a
   sentence the reader could repeat (for example: God often asks for obedience before
   he gives understanding).
2. **The human story.** The people in the day's passages, what they faced and what they
   chose, told only as far as the point needs. Where the day has several passages, the
   point usually lives in how they answer each other.
3. **The turn to the reader.** The last paragraph speaks to the reader's own life:
   what this asks of them, offers them or changes for them today.
4. **The Meditation.** One question the reader carries into the passages and the day.

## The voice

VerseMate speaks about Scripture the way a careful, warm Bible teacher does at a kitchen
table: plain words, short sentences, no performance.

- **Direct and concise.** Say the thing. No throat-clearing openers ("In today's
  passage we will see..."), no stock phrases ("God is good all the time", "let go and
  let God", "on fire for God"), no rhetorical questions stacked three deep.
- **Know the context, then leave most of it out.** Read where the passage sits: what
  came before and after, who is speaking, who is listening. Getting the setting right
  keeps the point true. But the reader does not need the setting taught; give only the
  one fact the point stands on.
- **One point, drawn from the text.** The message comes out of what the passages
  actually say. Pick one thread and follow it; do not cover the day.
- **Concrete where the Bible is concrete.** When a passage names a person, a command, a
  choice or a promise, name it plainly, with its reference. Do not blur a specific text
  into a general mood.
- **Honest where Christians differ.** On questions sincere believers read differently
  (the end times, baptism, church order, the nature of final judgment, the day of
  worship), say what the passage states and stop there. Do not settle a debate the text
  does not settle, and do not promote one church's distinctives. Most days these
  questions do not arise: do not raise them where the passage only touches them.
- **No word studies.** A Hebrew or Greek word is explanation, not reflection. Leave it
  to the reader's study notes.
- **Warm, not sentimental.** Speak to the reader as "you" or "we". Name real
  difficulty (grief, doubt, failure, waiting) without dramatising it.

## What makes them read alike, and how to avoid it

A reader meets one of these every day for a year. The first pilot showed how they start
to sound like a template, so:

- **Aim for about 200 words.** 150 to 250 is the limit, not the target. Short
  paragraphs, often two to four sentences.
- **Retell only what the point needs.** Most of the words go to the point and the turn
  to the reader, not to plot.
- **Vary the number of paragraphs** (three, four or five) to fit the day.
- **Do not invent a theme.** When a day's passages do not share a thread, do not make
  one up. Take the strongest passage as the centre and let the others stand beside it,
  or leave them for the reader.
- **No stock line for unrelated readings.** When the passages speak to different
  things, do not announce it with a set phrase ("the other readings speak to different
  things").
- **No "X, not Y" framing** ("a relationship, not a feeling", "through suffering, not
  around it"). Say what the thing is.
- **Vary the openings.** Never open with "Today's passages", "Today's reading" or
  "Today". The first line is the point, said in a fresh way each day: sometimes a
  claim, sometimes a person in a moment, sometimes a contrast the passages draw.
- **Vary the last paragraph.** Do not end with an "If you are..." or "Whatever you are
  facing" line, and do not end by telling the reader which verses to reread. Avoid
  closing most days on two short contrasting sentences.
- **Meditations in different shapes.** Not every question starts with "How can you" or
  "Where in your life". Some ask what the reader would have done in the scene, some ask
  them to name one thing, some ask what a promise changes about a specific day ahead.
  Keep it one honest question the reader can answer, never a quiz on the text.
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
4. Quote only short phrases of Scripture, and attribute no words to anyone outside it:
   no quotations of preachers, theologians, hymns or sayings, and no paraphrase
   presented as someone's words.

## The shape

A devotional is Markdown in exactly this shape:

```markdown
# <title>

<paragraph>

<paragraph>

<paragraph>

> <meditation question>
```

- **Title**: at most 60 characters. It may be the day's own title or a sharper one.
- **Paragraphs**: three to five, short.
- **Meditation**: one question, one sentence ending in `?`, in a single quote block
  (`> `) at the end. The app shows it under a "Meditation" label, so do not write
  "Meditation:" yourself. No prayer, anywhere.
- **Length**: 150 to 250 words for the paragraphs (the title and the question are not
  counted). That reads in about two minutes.
- **No other Markdown**: no sub-headings, lists, bold or italics, links, images or
  HTML, and no quote block except the Meditation. The check rejects `*`, `_`,
  backticks, angle and square brackets and web addresses anywhere in the text.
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

### Short Scripture phrases

A devotional may quote a short phrase of Scripture when the words themselves carry the
point (the owner, 2026-12-21). Most days need one at most.

- **In double quotation marks** (`"..."` or `“...”`), at most 12 words each, and at most
  three in a devotional. Never single quotation marks, guillemets or a quote block.
- **In a sentence that cites its verse**: `Jesus offers the weary "rest for your souls"
  (Matthew 11:29).`
- **Words that match the verse**, in wording close to how common translations render it.
  Read the verse before quoting it; never quote from memory. Where translations differ
  sharply, describe the verse in your own words instead.
- **No translation named** (no NASB, KJV, ESV, NIV or any other), and no passage quoted
  at length: the reader reads the full text in their own version right after.
- Nothing else goes in quotation marks: no other speaker, no scare quotes, no titles.
  An apostrophe inside or after a word (`God’s`, `don't`, `the disciples'`) is fine.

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
    "1": { "text": "# Title\n\nParagraph...\n\n> A question?", "writer": "writer-1" }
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
