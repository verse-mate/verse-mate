#!/usr/bin/env python3
"""Build packages/database/data/original-words/ from CrossWire's KJV module.

kjv-strongs.tsv: one line per verse that has Strong's tags: book_id, chapter, verse, then the
verse's Strong's numbers (each once, in order of first use), tab-separated, numbers as G26 / H1254.

kjv-words.tsv: one line per Strong's number: the number, then the English the KJV translates it
with, most frequent first (up to 4 of one or two words, each used at least twice unless it is the
only one), as
"word=count" fields, tab-separated: "G26	love=86	charity=27".

    pip install pysword
    curl -L -o /tmp/KJV.zip https://crosswire.org/ftpmirror/pub/sword/packages/rawzip/KJV.zip
    mkdir -p /tmp/sword/KJV && unzip -o /tmp/KJV.zip -d /tmp/sword/KJV
    python3 build_kjv_word_index.py /tmp/sword/KJV ../../packages/database/data/original-words

The module (KJV 3.1): Strong's numbers in the Old Testament from The Bible Foundation, in the New
from CrossWire's KJV2003 project; CrossWire grants use of the text for any purpose. English
Bibles number verses alike, so the index serves every English version, not just the KJV.
"""
import collections
import re
import sys
from pathlib import Path

from pysword.modules import SwordModules

TAG = re.compile(r'lemma="([^"]+)"')
NUM = re.compile(r"strong:([GH])0*(\d+)")
# A tagged word and the English inside it: <w lemma="strong:G25 ..." ...>loved</w>
WORD = re.compile(r'<w lemma="([^"]+)"[^>]*>(.*?)</w>', re.S)
ARTICLE = "G3588"
# Words the KJV puts before a word's own English: articles, prepositions, pronouns, helping verbs
# ("thy god", "thou shalt love", "when they were created" are god, love, created)
FILLER = (
    "and the a an of to in for with by from that which unto upon thy thine his her its their our "
    "your my mine thou shalt shall will wilt i he she it we ye they them him me us you when were "
    "was is are be been hath have had not do did doth dost also so all this these those then "
    "there o who whom but as against behold no through now even yea because therefore thee above may"
).split()
# Trailing pronouns of a question or a possessive ("lovest thou", "lord's")
TRAILING = re.compile(r"(?:\s+(?:thou|ye|s)|'s)+$")
LEADING = re.compile(r"^(?:(?:" + "|".join(FILLER) + r")\s+)+")
MAX_WORDS = 4


def numbers(lemma: str) -> list[str]:
    out = []
    for part in lemma.split():
        m = NUM.match(part)
        if m:
            out.append(f"{m.group(1)}{int(m.group(2))}")
    return out


def english(inner: str) -> str:
    """The words inside a tag, lower case, without markup, punctuation or a leading "and the" ."""
    text = re.sub(r"<[^>]+>", "", inner).lower()
    text = re.sub(r"[^a-z' -]", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    stripped = TRAILING.sub("", LEADING.sub("", text + " ").strip()).strip()
    # A rendering that is all filler ("even" for kai) stays, except a bare article
    if stripped:
        return stripped
    return text if " " not in text and text not in ("the", "a", "an") else ""


def main(path: str, out_dir: str) -> None:
    modules = SwordModules(path)
    modules.parse_modules()
    bible = modules.get_bible_from_module("KJV")
    books = bible.get_structure().get_books()
    renderings: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    out = Path(out_dir)
    with open(out / "kjv-strongs.tsv", "w") as verses_file:
        for book_id, book in enumerate(books["ot"] + books["nt"], start=1):
            for chapter in range(1, book.num_chapters + 1):
                for verse in range(1, book.chapter_lengths[chapter - 1] + 1):
                    raw = bible.get(books=[book.name], chapters=[chapter], verses=[verse], clean=False)
                    seen: list[str] = []
                    for tag in TAG.finditer(raw):
                        for number in numbers(tag.group(1)):
                            if number not in seen:
                                seen.append(number)
                    if seen:
                        print(book_id, chapter, verse, " ".join(seen), sep="\t", file=verses_file)
                    # The English a word is translated with: a tag with one number, or one number
                    # and the Greek article ("the world" for the article and kosmos)
                    for tag in WORD.finditer(raw):
                        nums = [n for n in numbers(tag.group(1)) if n != ARTICLE] or numbers(tag.group(1))
                        word = english(tag.group(2))
                        if len(nums) == 1 and word:
                            renderings[nums[0]][word] += 1
    with open(out / "kjv-words.tsv", "w") as words_file:
        for number in sorted(renderings, key=lambda n: (n[0], int(n[1:]))):
            top = renderings[number].most_common()
            # A word or two, not a phrase; a filler word ("and" for kai) only as the commonest
            short = [(w, c) for i, (w, c) in enumerate(top)
                     if len(w.split()) <= 2 and (i == 0 or w not in FILLER)]
            kept = [(w, c) for w, c in short[:MAX_WORDS] if c >= 2] or (short or top)[:1]
            print(number, *(f"{w}={c}" for w, c in kept), sep="\t", file=words_file)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
