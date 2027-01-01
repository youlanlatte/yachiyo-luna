"""Bake only the authored ambient cues. Live replies use the Android engine."""
import hashlib, os, re, sys
from pathlib import Path
from math import gcd
import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

os.environ["HF_HUB_OFFLINE"] = os.environ["TRANSFORMERS_OFFLINE"] = "1"
root = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(root/"scripts"))
from yachiyo_text import normalize_for_tts
from hayakoe import TTS

project = Path(__file__).resolve().parents[3]
src = project/"apps/android/app/src/main/java/luna"
out = Path(sys.argv[2]).resolve() / "idle"
out.mkdir(exist_ok=True, parents=True)
texts = [text for file in ("VrmStage.kt", "IdleExtras.kt")
         for text in re.findall(r'Greeting\("([^"]+)"', (src/file).read_text("utf8"))]
assert len(set(texts)) == 120
runtime = str(root/"models/hayakoe_runtime_src")
name = "yachiyo_hayakoe"
tts = TTS(device="cpu", bert_source=runtime, cache_dir=str(out.parent/"bakeCache"), cpu_threads=4)
speaker = tts.load(name, source=runtime).prepare().speakers[name]
tmp = out.parent/"raw_idle.wav"
for i, text in enumerate(texts,1):
    key = hashlib.sha256(text.encode()).hexdigest()[:20]
    speaker.generate(normalize_for_tts(text), style="Neutral").save(tmp)
    samples, sr = sf.read(tmp, dtype="float32")
    scale = gcd(sr,24000)
    pcm = resample_poly(samples,24000//scale,sr//scale)
    peak = np.abs(pcm).max()
    assert np.isfinite(peak) and .001 < peak and len(pcm) >= 12000 and pcm.ndim == 1, text
    sf.write(out/(key+".wav"),pcm*(.91/peak),24000,subtype="PCM_16")
    print(f"{i}/{len(texts)}  {key}  {len(pcm)/24000:.2f}s",flush=True)
tmp.unlink()
