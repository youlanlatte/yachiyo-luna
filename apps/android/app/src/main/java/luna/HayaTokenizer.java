package luna;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.text.Normalizer;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;

/** The character-level JP DeBERTa tokenizer and JP-Extra's add_blank alignment. */
final class HayaTokenizer {
    private final Map<String, Integer> vocab;
    private final Map<String, Integer> symbols;

    HayaTokenizer(File root) throws IOException {
        vocab = read(new File(root, "vocab.txt"), 22012);
        symbols = read(new File(root, "phones.txt"), 112);
        if (vocab.getOrDefault("[CLS]", -1) != 1 || vocab.getOrDefault("[SEP]", -1) != 2 ||
                vocab.getOrDefault("[UNK]", -1) != 3 || symbols.getOrDefault("_", -1) != 0) {
            throw new IOException("Invalid HayaKoe vocabulary");
        }
    }

    private static Map<String, Integer> read(File file, int expected) throws IOException {
        Map<String, Integer> map = new HashMap<>(expected * 4 / 3 + 1);
        int row = 0;
        for (String symbol : Files.readAllLines(file.toPath(), StandardCharsets.UTF_8)) {
            map.put(symbol, row++);
        }
        if (row != expected) throw new IOException("Incomplete " + file.getName());
        return map;
    }

    // HayaJapanese has already removed spaces/controls and joined OpenJTalk's surface forms.
    long[] tokenize(String clean) {
        String s = Normalizer.normalize(clean, Normalizer.Form.NFKC);
        long[] ids = new long[s.codePointCount(0, s.length()) + 2];
        ids[0] = 1;
        int pos = 1;
        for (int i = 0; i < s.length();) {
            int next = s.offsetByCodePoints(i, 1);
            ids[pos++] = vocab.getOrDefault(s.substring(i, next), 3);
            i = next;
        }
        ids[pos] = 2;
        return ids;
    }

    static final class Input {
        final long[] tokens, phones, tones, languages;
        final int[] repeats;

        Input(long[] tokens, int phoneCount) {
            this.tokens = tokens;
            repeats = new int[tokens.length];
            phones = new long[2 * phoneCount + 1];
            tones = new long[phones.length];
            languages = new long[phones.length];
        }

        // [1, tokens, hidden] -> [1, hidden, phones], identical to repeat_interleave + transpose.
        float[] expand(float[] hidden, int width) throws IOException {
            if (hidden.length != tokens.length * width) {
                throw new IOException("Unexpected HayaKoe BERT width");
            }
            float[] expanded = new float[width * phones.length];
            int pos = 0;
            for (int t = 0; t < repeats.length; ++t) {
                int k = pos;
                for (int d = 0; d < width; d++, k += phones.length) {
                    Arrays.fill(expanded, k, k + repeats[t], hidden[t * width + d]);
                }
                pos += repeats[t];
            }
            return expanded;
        }
    }

    Input encode(HayaJapanese.Result g) throws IOException {
        Input input = new Input(tokenize(g.normalized), g.phones.length);
        if (g.phones.length != g.tones.length || input.tokens.length != g.word2ph.length) {
            throw new IOException("HayaKoe G2P and BERT length mismatch");
        }
        int sum = 0;
        for (int i = 0; i < input.repeats.length; ++i) {
            int count = g.word2ph[i];
            if (count < 0 || count > g.phones.length) throw new IOException("Invalid HayaKoe alignment");
            sum += count;
            input.repeats[i] = 2 * count;
        }
        if (sum != g.phones.length) throw new IOException("Unaligned HayaKoe phonemes");
        input.repeats[0]++; // Leading blank assigned to CLS. Remaining blanks follow each phone.
        for (int i = 0; i < g.phones.length; i++) {
            Integer id = symbols.get(g.phones[i]);
            if (id == null || g.tones[i] < 0 || g.tones[i] > 1) {
                throw new IOException("Invalid HayaKoe phone or tone at " + i);
            }
            int j = 2 * i + 1;
            input.phones[j] = id;
            input.tones[j] = 6 + g.tones[i];
            input.languages[j] = 1;
        }
        return input;
    }
}
