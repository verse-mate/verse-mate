#!/usr/bin/env python3
"""Build packages/database/data/original-words/kjv-strongs.tsv from CrossWire's KJV module.

One line per verse that has Strong's tags: book_id, chapter, verse, then the verse's Strong's
numbers (each once, in order of first use), tab-separated, numbers as G26 / H1254 (no padding).

    pip install pysword
    curl -L -o /tmp/KJV.zip https://crosswire.org/ftpmirror/pub/sword/packages/rawzip/KJV.zip
    mkdir -p /tmp/sword/KJV && unzip -o /tmp/KJV.zip -d /tmp/sword/KJV
    python3 build_kjv_word_index.py /tmp/sword/KJV > ../../packages/database/data/original-words/kjv-strongs.tsv

The module (KJV 3.1): Strong's numbers in the Old Testament from The Bible Foundation, in the New
from CrossWire's KJV2003 project; CrossWire grants use of the text for any purpose. English
Bibles number verses alike, so the index serves every English version, not just the KJV.
"""
import re
import sys

from pysword.modules import SwordModules

TAG = re.compile(r'lemma="([^"]+)"')
NUM = re.compile(r"strong:([GH])0*(\d+)")


def main(path: str) -> None:
    modules = SwordModules(path)
    modules.parse_modules()
    bible = modules.get_bible_from_module("KJV")
    books = bible.get_structure().get_books()
    for book_id, book in enumerate(books["ot"] + books["nt"], start=1):
        for chapter in range(1, book.num_chapters + 1):
            for verse in range(1, book.chapter_lengths[chapter - 1] + 1):
                raw = bible.get(books=[book.name], chapters=[chapter], verses=[verse], clean=False)
                seen: list[str] = []
                for tag in TAG.finditer(raw):
                    for part in tag.group(1).split():
                        m = NUM.match(part)
                        if m:
                            number = f"{m.group(1)}{int(m.group(2))}"
                            if number not in seen:
                                seen.append(number)
                if seen:
                    print(book_id, chapter, verse, " ".join(seen), sep="\t")


if __name__ == "__main__":
    main(sys.argv[1])
