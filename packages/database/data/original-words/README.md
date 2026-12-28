# Original-language word index

`kjv-strongs.tsv`: for every verse, the Strong's numbers of the Greek and Hebrew words behind it
(book_id, chapter, verse, numbers in order of first use, tab-separated). Loaded into
`original_word_verses` by the migration `20261228160000-original-word-verses`; it lets a search
for a Greek or Hebrew word ("agape", "G26") list the verses that use it, in the reader's version.

`kjv-words.tsv`: for every Strong's number, the English the KJV translates it with, most frequent
first (`G26	love=84	charity=27`): up to four renderings of one or two words, leading pronouns,
articles and helping verbs taken off ("thou shalt love" counts as love). Loaded into
`original_word_renderings`; a search shows them for the many words the lexicon has no gloss for.

Source: CrossWire's KJV module 3.1 (King James Version with Strong's numbers). Old Testament
numbers from The Bible Foundation, New Testament numbers from CrossWire's KJV2003 project
(synchronized to the Textus Receptus); CrossWire grants use of the text for any purpose. English
Bibles number verses alike, so the index serves every English version. Other languages may number
some verses differently (Psalms in the Russian Synodal), like the top 100 verses.

Rebuild: `scripts/strongs-ingest/build_kjv_word_index.py` (instructions at its top).
