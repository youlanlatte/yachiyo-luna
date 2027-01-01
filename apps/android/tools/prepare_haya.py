"""Stage this local Yachiyo HayaKoe JP-Extra export. Run with its venv Python.

python apps/android/tools/prepare_haya.py <yachiyo_hayakoe directory>
No original recordings, source paths, training labels or training config enter assets.
OpenJTalk dictionaries are staged separately into the same destination.
"""
import argparse
import ast
import hashlib
import json
import shutil
import tempfile
from pathlib import Path

import numpy as np
import onnx




def export_graph(source, dest, expected):
    with source.open("rb") as f:
        digest = hashlib.sha256()
        for data in iter(lambda: f.read(1048576), b""):
            digest.update(data)
    if digest.hexdigest() != expected:
        raise ValueError(f"Unexpected HayaKoe checkpoint: {source.name}")
    graph = onnx.load(source)
    # External initializers keep hundreds of MB out of protobuf parsing on Android.
    # Align for the 16 KiB page size, preserving original precision and graph operators.
    with (dest / (source.stem + ".data")).open("wb") as weights:
        for tensor in graph.graph.initializer:
            if len(tensor.raw_data) < 16384:
                continue
            offset = (weights.tell() + 16383) & ~16383
            weights.seek(offset)
            weights.write(tensor.raw_data)
            onnx.external_data_helper.set_external_data(
                tensor, location=Path(weights.name).name, offset=offset, length=len(tensor.raw_data))
            tensor.ClearField("raw_data")
    output = dest / source.name
    output.write_bytes(graph.SerializeToString())
    onnx.checker.check_model(str(output))


def stage(root, directory):
    runtime = root / "models/hayakoe_runtime_src/onnx"
    speaker = runtime / "speakers/yachiyo_hayakoe"
    bert = runtime / "bert/q8"
    config = json.loads((speaker / "config.json").read_text("utf-8"))
    tokenizer = json.loads((bert / "tokenizer_config.json").read_text("utf-8"))
    if not (config["version"] == "2.7.0-JP-Extra" and config["data"]["add_blank"]
            and config["data"]["sampling_rate"] == 44100
            and config["data"]["style2id"] == {"Neutral": 0}
            and tokenizer["subword_tokenizer_type"] == "character"):
        raise ValueError("Incompatible HayaKoe export")
    export_graph(bert / "bert_q8.onnx", directory,
                 "1c0e17e0d30a8d1d371638055cace156c80ed2af98c0afdb9cef6057e3161cf7")
    export_graph(speaker / "synthesizer.onnx", directory,
                 "de650165de28d862f50a0bd4e1ac6b3f78548ad63a4dcf5f858797978aa12ca8")
    # The optional duration_predictor graph in the desktop package only estimates
    # pauses BETWEEN sentences. Our streaming synthesis graph predicts its own timings.
    style = np.load(speaker / "style_vectors.npy", allow_pickle=False)
    if style.shape != (1, 256) or not np.isfinite(style).all():
        raise ValueError("Invalid style")
    style.astype("<f4").tofile(directory / "style.f32")
    shutil.copyfile(bert / "vocab.txt", directory / "vocab.txt")
    src = (root / "repos/hayakoe/hayakoe/nlp/symbols.py").read_text("utf-8")
    tables = {node.targets[0].id: ast.literal_eval(node.value)
              for node in ast.parse(src).body
              if isinstance(node, ast.Assign) and isinstance(node.value, ast.List)}
    symbols = ["_"] + sorted(set(tables["ZH_SYMBOLS"] + tables["JP_SYMBOLS"] + tables["EN_SYMBOLS"]))
    symbols += tables["PUNCTUATIONS"] + ["SP", "UNK"]
    (directory / "phones.txt").write_bytes(("\n".join(symbols) + "\n").encode("utf-8"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("export", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.out.parent) as temp:
        stage(args.export, Path(temp))
        for path in Path(temp).iterdir():
            print(path.name, path.stat().st_size)
            path.replace(args.out / path.name)
