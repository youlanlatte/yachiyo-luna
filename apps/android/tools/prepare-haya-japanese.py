"""Prepare the local Japanese frontend beside HayaKoe's model files."""

import argparse
import json
import re
import shutil
from pathlib import Path

root = Path(__file__).resolve().parents[3]
parser = argparse.ArgumentParser()
parser.add_argument("dictionary", type=Path, help="Open JTalk UTF-8 v1.11 dictionary directory")
parser.add_argument("english", type=Path, help="HayaKoe english_to_katakana.json")
parser.add_argument("--source", type=Path, required=True)
parser.add_argument("--out", type=Path, required=True)
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)
for name in ["char.bin", "matrix.bin", "sys.dic", "unk.dic", "COPYING"]:
    shutil.copyfile(args.dictionary / name, args.out / name)
notice = (args.source / "LICENSE.md").read_text(encoding="utf-8")
jt = (args.source / "lib/open_jtalk/src/jpcommon/jpcommon.c").read_text(encoding="utf-8")
(args.out / "OPEN_JTALK_LICENSE").write_text(
    notice + "\n" + jt.split("#ifndef", 1)[0], encoding="utf-8")
# The runtime only queries ASCII letter runs. Store the fallback lexicon in
# bytewise order so phones need no resident hash table for the whole dictionary.
entries = json.loads(args.english.read_text(encoding="utf-8"))
with (args.out / "english.tsv").open("w", encoding="utf-8", newline="\n") as stream:
    for key, reading in sorted(entries.items()):
        if re.fullmatch("[a-z]+", key) and reading:
            assert "\t" not in reading and "\n" not in reading
            print(key, reading, sep="\t", file=stream)
