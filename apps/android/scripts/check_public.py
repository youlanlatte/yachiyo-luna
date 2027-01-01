"""Check the Git index (under apps/android or an unpacked Android snapshot) and optional public APK."""
from pathlib import Path
import re
import subprocess
import sys
import zipfile

root = Path(__file__).resolve().parents[1]
blocked = {"private", "build", ".gradle", ".kotlin", ".idea", "node_modules", "venv", ".venv",
           ".codex-attachments", "__pycache__", "modeling", "runtime", "llm", "yachiyo_hayakoe"}
allowed = set(".py .ps1 .kt .java .cjs .js .jsonl .json .html .xml .gradle .txt .cpp .properties .license .md .yml .bat .sh".split())
special = {".gitignore", ".gitattributes", "LICENSE", "gradlew"}
binary = {"gradle/wrapper/gradle-wrapper.jar", "app/src/main/res/drawable/luna.png"}
suspect = re.compile(rb"(?i)(?:[a-z]:[\\/]+Users[\\/]|[a-z]:[\\/]+Desktop[\\/]|-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-[a-zA-Z0-9_-]{24,}|gh[pousr]_[a-zA-Z0-9]{32,}|github_pat_[a-zA-Z0-9_]{25,}|AKIA[A-Z0-9]{16})")


def sources():
    if (root.parent.parent / ".git").exists():
        def git(*args):
            return subprocess.check_output(["git", *args], cwd=root)
        for name in git("ls-files", "-z", "--", ".").decode().split("\0"):
            if name:
                yield name, git("show", ":./" + name)
    else:
        for f in root.rglob("*"):
            if f.is_file() and not blocked.intersection(f.relative_to(root).parts):
                yield f.relative_to(root).as_posix(), f.read_bytes()


def check_apk(path):
    with zipfile.ZipFile(path) as z:
        files = z.namelist()
        for name in files:
            if name.startswith("assets/"):
                permitted = name.startswith("assets/asr/") or (root / "app/src/main" / name).is_file()
                if not permitted:
                    raise SystemExit("Unexpected APK resource: " + name)
            if name.endswith((".vrm", ".gguf", ".wav", ".flac", ".keystore", ".jks", "libluna_llm.so", "libluna_jtalk.so")):
                raise SystemExit("Local resource in APK: " + name)
        if sum(n.startswith("assets/asr/") for n in files) != 4:
            raise SystemExit("Incomplete ASR")
        print("Public APK inventory passed")


count = 0
for name, content in sources():
    path = Path(name)
    if (root / path).is_symlink() or blocked.intersection(path.parts) or len(content) > 2 ** 20:
        raise SystemExit("Unsafe source entry: " + name)
    if name not in binary:
        if name not in special and path.suffix.lower() not in allowed:
            raise SystemExit("Unreviewed file type: " + name)
        if path.name == "local.properties" or suspect.search(content) or b"\0" in content:
            raise SystemExit("Review local data in " + name)
    count += 1
if not count:
    raise SystemExit("No source files")
print("Checked", count, "files")
for apk in sys.argv[1:]:
    check_apk(apk)
