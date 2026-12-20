"""Local CPU inference for Luna's Pocket JA export. Text in stdin, mono 24k PCM16 out."""
import math
from pathlib import Path
import re
import sys
import numpy as np
import onnxruntime as ort


def tokenize(text, vocab):
    text = re.sub(r'\s+', ' ', text.strip())
    text = ''.join(chr(ord(c) - 0xfee0) if '！' <= c <= '～' else c for c in text)
    text = re.sub(r'''[「」『』()【】\[\]〈〉《》“”"‘’'♪*#]''', '', text)
    text = re.sub('[〜~―‐]', 'ー', text).translate(str.maketrans('。、; ', '.,,▁'))
    if not text or len(text) > 170:
        raise ValueError('sentence length')
    text = '▁' + text + ('' if text[-1] in '.?!…' else '.')
    scores = [0.] + [-math.inf] * len(text)
    prev = [0] * len(scores)
    width = max(map(len, vocab))
    for i in range(len(text)):
        for j in range(i+1, min(i+width, len(text))+1):
            piece = vocab.get(text[i:j])
            if not piece and j != i+1:
                continue
            score = scores[i] + (piece[1] if piece else -30)
            if score > scores[j]:
                scores[j], prev[j] = score, i
    parts, i = [], len(text)
    while i:
        word = text[prev[i]:i]
        parts.append([vocab[word][0]] if word in vocab else [4+b for b in word.encode()])
        i = prev[i]
    return np.array([[0] + [x for part in reversed(parts) for x in part]], dtype=np.int64)


def synthesize(root, sentences):
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    opts.inter_op_num_threads = 1
    def session(name):
        return ort.InferenceSession(str(root/name), opts, providers=['CPUExecutionProvider'])
    voice = np.fromfile(root/'voice.bin', '<f4').reshape(1, -1, 1024)
    if not (38 <= voice.shape[1] <= 126 and np.isfinite(voice).all() and np.abs(voice).max() <= 10000):
        raise ValueError('speaker condition')
    empty = np.zeros((1,1,1024), np.float32)
    speaker = np.concatenate((empty, voice), axis=1)
    vocab = {}
    for line in (root/'vocab.tsv').read_text('utf8').splitlines():
        idx, score, word = line.split('\t', 2)
        vocab[word] = (int(idx), float(score))
    step, decoder = session('step.onnx'), session('decoder.onnx')
    rng = np.random.default_rng()
    for sentence in sentences:
        ids = tokenize(sentence, vocab)
        if ids.size > 256:
            raise ValueError('too many tokens')
        prev = np.full((1,1,32), np.nan, np.float32)
        cache = np.zeros((6,2,1,16,1,64), np.float32)
        end = min(180, 40 + 10 * ids.size)
        frames = []
        while len(frames) < end:
            prev, eos, cache = step.run(None, {
                'voice': empty if frames else speaker, 'ids': ids[:, :1] if frames else ids,
                'prev': prev, 'cache': cache, 'noise': rng.normal(0, math.sqrt(.3), (1,32)).astype(np.float32)
            })
            if len(frames) >= 6 and eos.item() > -4:
                end = min(end, len(frames)+6)
            frames.append(prev)
        samples = decoder.run(None, {'z':np.concatenate(frames, axis=1)})[0].ravel()
        peak = np.max(np.abs(samples))
        if not np.isfinite(peak) or peak < .0001:
            raise ValueError('silent audio')
        pcm = (samples * min(5, .92/peak)*32767).astype('<i2')
        sys.stdout.buffer.write(pcm.tobytes())
        sys.stdout.buffer.flush()


if __name__ == '__main__':
    synthesize(Path(sys.argv[1]), sys.stdin.buffer.read(8192).decode('utf8').splitlines())
