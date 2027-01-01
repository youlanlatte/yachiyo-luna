"""Bundle only known HayaKoe runtime files. Rebuild the pinned manifest on model changes."""
import hashlib
from pathlib import Path
import zipfile
import sys
folder = Path(sys.argv[1]).resolve()
index = folder/"haya.sha256"
names = """bert_q8.onnx bert_q8.data synthesizer.onnx synthesizer.data phones.txt vocab.txt
style.f32 char.bin sys.dic matrix.bin unk.dic english.tsv COPYING OPEN_JTALK_LICENSE""".split()
with zipfile.ZipFile(folder/"haya-ja.zip","w",compression=zipfile.ZIP_DEFLATED,compresslevel=1) as dst:
    lines = []
    for name in names:
        src = folder/"haya"/name
        md = hashlib.sha256()
        with src.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1<<20), b""):
                md.update(chunk)
        lines.append(f"{md.hexdigest()} {src.stat().st_size} {name}\n")
        dst.write(src,name)
index.write_bytes("".join(lines).encode())
print(index,(folder/"haya-ja.zip").stat().st_size)
