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
correction is a new migration that writes them again. Taking them back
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

## Portuguese

For readers in Brazil. Readers elsewhere get the same text.

- **"Você", always.** Never "tu", "te", "teu", "contigo" or "vós" in your own words, not even the
  spoken "eu te digo". The plural is "vocês", and most sentences need no plural. "We" is "nós", used where the
  English uses it; "a gente" is too loose for these texts, except in a line someone says aloud.
- **Words quoted from the Bible keep theirs.** That Bible says "tu" to God ("tu estás comigo") and "você"
  to people. When a quoted "tu" sits badly beside your "você", quote other words of the verse.
- **That Bible is a draft, and part of it was translated by a machine.** Ten of its verses end with text that is not
  Scripture: Numbers 13:33, Jeremiah 1:19, Lamentations 2:22, Luke 7:50, Psalms 88:18, 89:52, 98:9 and 99:9, Isaiah
  42:25 and 43:28. The check refuses a day that carries any of it. Compare the sense of every quote with the
  Berean verse, and quote other words when they disagree.
- **A prayer in your own words** speaks to God as "Senhor" and "o Senhor" ("Senhor, eu não sei o que o Senhor está
  fazendo"), or is told instead of spoken ("Davi pede que Deus o examine"). Never "você" for God.
- **Brazil's Portuguese.** "Estou esperando", not "estou a esperar"; "ônibus", "celular", "café da manhã". The
  pronoun goes before the verb in most sentences ("Deus nos chama", "que se aproxima"), but does not open one.
  No "far-se-á", no slang and nothing that marks one region.
- **150 to 300 words** in the paragraphs. Most days land near 210.
- **"Seu" is the trap.** It is yours, his, hers and theirs. Keep it for the reader or for the subject beside it, say
  "dele", "dela" or the name for anyone else, and drop it where the owner is plain ("levante a mão", not
  "levante a sua mão").
- **Pronouns.** Leave "ele" and "ela" out where the verb is clear, and put the name back where two people could be
  meant. "Ele" for a thing is an English "it": name the thing or leave it out.
- **Watch these English habits:** strings of gerunds, and "vai estar fazendo"; the passive ("foi dado por");
  adjectives before the noun; "um" and "uma" copied over; "é que" fillers; and very short sentences three in a row.
- **The question** ends with `?`, one sentence: `> O que você faria hoje se...?`. Put it in the order someone would
  ask it aloud, with "que" or "quem" near its verb.
- **God.** "Deus", "o Senhor", "Jesus", "o Espírito Santo", "Cristo". Pronouns for God are lower case ("ele",
  "seu"). "The LORD" is "o Senhor" in your words and stays `SENHOR` inside a quote, as that Bible prints it.
- **Names of people and places** are the ones of the Portuguese Bible for quotes; look them up in the cited verse
  (Tiago, Jacó, Ezequias, Isabel, Belém). "The Word" of John 1 is "o Verbo".
- **Church words** are the common ones across evangelical churches: "graça", "perdão", "arrepender-se", "evangelho",
  "a cruz", "a igreja". "Believers" is "quem crê", "os que creem" or "cristãos"; "crente" alone is a label in Brazil.
  "Justify" is "justificar"; "tornar justo" takes a side the English leaves open.
  "Devotional" is "devocional", masculine.
- **Inclusive where the English is.** "People" is "as pessoas"; "brothers and sisters" is "irmãos". "Cansado", "sozinho",
  "ocupado", "grato" and "obrigado" make the reader a man: use "sem forças", "sem companhia", "com o dia cheio", "com gratidão", or
  turn the sentence to what the person does.
- **No dashes as punctuation.** A comma, a colon or a full stop.
- **Titles** take a capital only on the first word and names.
- **This Bible is a draft still under revision.** Read the verse beside the English before quoting. When it reads badly,
  has a slip (a space before a comma, a verb that does not agree) or says something else than the English one, say the point in your own words, without quotation marks.
- **What the Spanish reviews kept finding,** and Portuguese invites as much. Look for these before you hand a day over:
  - An English shape in Portuguese words. If you can hear the English, write it again.
  - A sentence that can be read two ways, the first one worst. "Esperar" is to wait, to hope and to expect; "conta" tells, counts
    or is a bill; "só" is only or alone; "ganhar" is to earn, to win and to be given. Give each the words that settle it.
  - "Cada um", "isso", "o", "a" or "seu" far from what they stand for. Name it again.
  - A word cut off from the one it belongs to, so the reader joins it to the wrong one. Keep them side by side.
  - A time that may belong to either of two verbs. Put it first.
  - A claim that moved: "não têm limites" for "never fail", "nascido para ser rei" for "born king", "deixou" for "deserted". Someone
    made the subject of what was done to them, or by others.
  - A single word taken from the Bible for quotes where other Bibles and the English say something else.
  - A quote that breaks the sentence around it. Read aloud through the quotation marks: person, tense and mood must hold.
  - A closing question that has to be read twice, or one made shorter that asks something else. A yes or no question stays one,
    a temptation stays a temptation, a contrast stays.
- **What the first Portuguese review found.**
  - The closing question is the weakest line: 8 of the first 19 were sent back. It may open on a preposition
    ("Com quem você poderia...?") when the verb follows soon and there is one way to hear it; "Para que coisa..." and "De quem são..." were
    misread. Say it aloud once, then check it against the English.
  - More words with two readings: "de novo" (again, anew), "voltar atrás", "aniversário" (heard as a birthday), "para" as a verb,
    "sair daqui", "de uma vez", "mudar" for something shaken.
  - "Seu" right after another person's name: "tomar o seu jugo" is the reader's yoke. Say "o jugo de Jesus".
  - A quote that follows a noun is a noun phrase, not a command.
  - When a psalm turns from "ele" to "tu", show it: quote both.
- **What the second one found.**
  - English word for word is the main fault: "árvore de família", "começa com deixar", "no longo meio da espera", "contar muito",
    "uma hora fiel", "até onde chega". Ask how a Brazilian would say the thing.
  - An English command used as a condition ("Keep a record and...") becomes real advice. Say "Quando você...".
  - "Antes da hora" is too early, not ahead of time. "Parar o tempo", "olhar claro", "quem está esperando" and "mais que Deus" have two readings.
  - "Que" after a person joins the nearest noun: "das pessoas que o Senhor tinha tirado dela" has God take people from a grieving woman.
  - "Quem criou você", meaning who raised you, is heard as the Creator.
- **What Romans and John found.** "No túmulo" and "naquele poço" put people inside: say "junto ao túmulo", "ao lado do poço". "Seu",
  "sua" and "lhe" came before the person was named. Name the person first.
- **What Acts and Psalms found.** "Seu" for the psalmist's things is heard as the reader's: "querem tirar a sua vida" can even suggest
  suicide. Say "a vida dele" or "a vida de Davi". "Um homem só", "uma linha só que" and "começou agora" have two readings. "Dar bronca" is slang.
- **What Proverbs and The Gospels found.** "Dele", "o pai dele" and "matá-lo" after two people fall to the last one named: "a alegria dele",
  right after "Jesus", gave John's joy to Jesus. "Como seu servo" made the Lord the servant. Name the person. "Parece" for "it looks like",
  "olhar por cima do ombro" (to look down on someone), "sem querer" and "esperar demais" say something else.
- **What reading every day beside its verses found.** The verse wins over the English. Before handing a day over, check each statement about
  Scripture against the English Bible verse: who acts, on whom, how many, when, and why.
  - The English sometimes says more: "a household that trusts her" where Proverbs 31:11 says her husband; "dragged" for brought; "left at once"
    for got ready; a number of people turned into all of them. Write what the verse says.
  - "If a town does not welcome you" is a condition, not a warning that some will not.
  - Outside quotation marks, do not take a word only the Portuguese Bible has: "sede" where the English Bible says weary.
  - The people's armies became God's ("os seus exércitos") and Jesus explained what was written about Moses ("dele mesmo").
- **What the New Testament found.** A quote that changes person inside your sentence ("perguntam se ele quer que 'mandemos descer...'"): quote less, or let
  the verse say the whole thought.
  - "Ela" and "ele" for people nobody named, copied from "she... he". Say "a pessoa".
  - "Contas fechadas" are bank accounts, "fila" is people waiting, "criam na Judeia" is believing in Judea, "conta com isso" is relying on it,
    "o próprio poder" is power itself.
  - A title about a letter that lands on the person: "Pedro também achava Paulo difícil".
- **What the Bible in 90 Days found.** English leaves words out where Portuguese cannot: "um amigo que não está" (well), "ficou sem para que" (something).
  Write the whole phrase.
  - "Aleijado" is an insult in Brazil: say what the person could not do. "Sustentar" someone is to pay for them. "Fora da terra", with no
    land named, is off the earth. "Chegar aos pés de" is an idiom. "Quebrar" a person is money trouble.
  - A closing question with "quem" or "que pessoa" far from its verb ("Que pessoa você já deu como..."): put them side by side.
- **What the Bible in a Year found.** Titles and closing questions are the weakest lines: read each alone, aloud, as a stranger would.
  - A title gives no feeling, motive or action the verse lacks, does not open with "Ele" or "Elas" for nobody named, and keeps the tense: "I will
    give" is not "Deus deu".
  - A closing question has one verb, with the person early: "Quem faz...", not "O bom trabalho de que pessoa...". "Is there someone who...?" does not
    become "Que pessoa você...?", which accuses the reader.
  - "Counts as" is "considera" or "é": "o texto conta isso a favor deles" is heard as telling.
  - Two readings: "raiva de outra pessoa", "crê no seu trabalho", "terminou com ele", "carro" for a chariot, "para" beside a subject.
  - "Isso", "aquilo" and "lhe" point to the last thing named. Name the thing.
  - The reader has no gender: "ficar ali sem fazer nada", not "ficar parado". "Ficar para trás" does not mean alone.
  - When the Portuguese verse lacks or changes a clause of the Berean, paraphrase the Berean without quotation marks.
  - "Mercy, not sacrifice" is not "more than sacrifice". "Most" and "some" need a verse that says so.
- **What M'Cheyne found.** Most lines rewritten had to be read twice.
  - "Para" as a verb is heard as the preposition: "deixa de". "Sabe que", "ouviu do jeito como" and "que bom trabalho seu" join the wrong words.
  - A quote with quotation marks keeps the person and the tense of the sentence around it, and no capital in the middle of it. When it cannot, paraphrase.
  - Words with another first meaning in Brazil: "pastor" (a minister), "reprovado" (an exam), "primeiro socorro", "fazer uma chamada" (by phone),
    "Tiro" opening a title (a shot), "cuide da própria vida" (mind your own business).
  - A scene, a motive or an order of events the verse does not tell is not written as fact, even as a picture: say "como se".
  - The question asks what the English asks: compare its verb, its person and its two halves.
- **A title is something people say.** Nine of the first 52 were rewritten because nobody would say them. Read it alone, before
  the text. If it is a participle ("Toda lágrima enxugada"), an adjective ("Pequena entre os clãs") or a "while" clause with nobody named, or a
  noun with a tail hung on it ("O perdão de vestir todo dia"), make it a short sentence or name the thing: "Deus enxugará toda lágrima",
  "Deus escolheu a pequena Belém", "Vista-se de perdão todos os dias".
  - A text that takes for granted something hard about the reader where the English says "if" or "perhaps".
