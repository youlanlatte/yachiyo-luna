package luna;

import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Open JTalk frontend for the Japanese JP-Extra speaker and character BERT. */
public final class HayaJapanese {
    public static final class Result {
        public final String normalized;
        public final String[] phones;
        public final int[] tones;
        public final int[] word2ph;

        private Result(String text, List<String> symbols, List<Integer> pitch, List<Integer> counts) {
            normalized = text;
            phones = symbols.toArray(new String[0]);
            tones = toArray(pitch);
            word2ph = toArray(counts);
        }

        private static int[] toArray(List<Integer> values) {
            int[] out = new int[values.size()];
            for (int i = 0; i < out.length; ++i) out[i] = values.get(i);
            return out;
        }
    }

    private static final Pattern ACCENT = Pattern.compile("/A:(-?\\d+)\\+(\\d+)\\+(\\d+)");
    private static final Pattern LENGTH = Pattern.compile("/F:(\\d+)_");
    private static final Pattern ENGLISH = Pattern.compile("[a-zA-Z]+");
    private static final Pattern THOUSANDS = Pattern.compile("[0-9]{1,3}(?:,[0-9]{3})+");
    private static final Pattern NUMBER = Pattern.compile("([$¥£€]?)([0-9]+)(?:\\.([0-9]+))?");
    private static final Pattern INVALID = Pattern.compile(
            "[^\\u3040-\\u309f\\u30a0-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff々〇" +
            "A-Za-zＡ-Ｚａ-ｚ\\u0370-\\u03ff\\u1f00-\\u1fff!?,.'-]+");
    private static final String PUNCTUATION = "!?,.'-";
    private static final String DIGITS = "零一二三四五六七八九";
    private final String directory;

    static {
        String testDll = System.getProperty("luna.jtalk.test");
        if (testDll == null) System.loadLibrary("luna_jtalk");
        else System.load(testDll);
    }

    public HayaJapanese(File modelDir) {
        directory = modelDir.getAbsolutePath();
    }

    private static native String[] analyze(String directory, String input, boolean readingOnly);

    /** Returns raw symbols and 0/1 tones. The engine inserts blanks and applies ID offsets. */
    public Result process(String text) {
        String input = normalize(text);
        if (input.isEmpty() || input.getBytes(StandardCharsets.UTF_8).length > 768)
            throw new IllegalArgumentException("Empty or oversized Japanese phrase");
        String[] analysis = analyze(directory, input, false);
        if (analysis == null) throw new IllegalArgumentException("Open JTalk produced no phones");
        // Native output is [word count, (surface, spoken phone count)*, full-context labels...].
        int words = Integer.parseInt(analysis[0]);
        List<String> spoken = new ArrayList<>();
        List<Integer> pitch = new ArrayList<>();
        prosody(analysis, 1 + words * 2, spoken, pitch);
        List<String> phones = new ArrayList<>();
        List<Integer> tones = new ArrayList<>();
        List<Integer> counts = new ArrayList<>();
        StringBuilder surfaces = new StringBuilder();
        phones.add("_");
        tones.add(0);
        counts.add(1);
        int cursor = 0;
        for (int i = 0; i < words; ++i) {
            String word = punctuation(analysis[1 + i * 2]);
            int count = Integer.parseInt(analysis[2 + i * 2]);
            if (word.isEmpty()) {
                if (count == 0) continue;
                throw new IllegalStateException("Open JTalk emitted a phone without a BERT character");
            }
            surfaces.append(word);
            if (count > 0) {
                for (int j = 0; j < count; ++j) {
                    phones.add(spoken.get(cursor));
                    tones.add(pitch.get(cursor++));
                }
            } else {
                // Open JTalk collapses repeated punctuation into a single pau.
                // Restore each original symbol, including sentence-final marks.
                count = word.length();
                for (int j = 0; j < count; ++j) {
                    char c = word.charAt(j);
                    phones.add(PUNCTUATION.indexOf(c) >= 0 ? String.valueOf(c) : c == 'ー' ? "-" : "'");
                    tones.add(0);
                }
            }
            // Distribute a word's phones evenly, leftmost characters first.
            for (int j = 0; j < word.length(); ++j)
                counts.add(count / word.length() + (j < count % word.length() ? 1 : 0));
        }
        if (cursor != spoken.size() || cursor == 0)
            throw new IllegalStateException("Open JTalk label count mismatch");
        phones.add("_");
        tones.add(0);
        counts.add(1);
        return new Result(surfaces.toString(), phones, tones, counts);
    }

    private static void prosody(String[] labels, int start, List<String> phones, List<Integer> tones) {
        int phrase = 0, level = 0;
        for (int i = start; i < labels.length; ++i) {
            String label = labels[i];
            int from = label.indexOf('-') + 1;
            String phone = label.substring(from, label.indexOf('+', from));
            boolean boundary = phone.equals("pau") || phone.equals("sil");
            if (!boundary) {
                if ("AEIOU".contains(phone)) phone = phone.toLowerCase(Locale.ROOT);
                phones.add(phone.equals("cl") ? "q" : phone);
                tones.add(level);
                Matcher a = ACCENT.matcher(label);
                if (!a.find() || i + 1 == labels.length) continue;
                Matcher n = ACCENT.matcher(labels[i + 1]);
                int next = n.find() ? Integer.parseInt(n.group(2)) : -1;
                int mora = Integer.parseInt(a.group(2));
                Matcher length = LENGTH.matcher(label);
                int size = length.find() ? Integer.parseInt(length.group(1)) : -1;
                boundary = "1".equals(a.group(3)) && next == 1 && "aeiouNcl".contains(phone);
                if (!boundary) {
                    if ("0".equals(a.group(1)) && next == mora + 1 && mora != size) level--;
                    else if (mora == 1 && next == 2) level++;
                }
            }
            if (boundary) {
                // A phrase with a fall on its first mora uses 0,-1. Shift that to 1,0.
                int low = 0;
                for (int j = phrase; j < tones.size(); ++j) low = Math.min(low, tones.get(j));
                for (int j = phrase; j < tones.size(); ++j)
                    tones.set(j, Math.min(1, tones.get(j) - low));
                phrase = tones.size();
                level = 0;
            }
        }
    }

    private String normalize(String text) {
        // Match the name reading used when preparing the speaker's training data.
        String s = Normalizer.normalize(text.replace("彩葉", "いろは"), Normalizer.Form.NFKC);
        Matcher words = ENGLISH.matcher(s);
        StringBuffer out = new StringBuffer();
        while (words.find()) words.appendReplacement(out, Matcher.quoteReplacement(readEnglish(words.group())));
        s = words.appendTail(out).toString();
        Matcher groups = THOUSANDS.matcher(s);
        out.setLength(0);
        while (groups.find()) groups.appendReplacement(out, groups.group().replace(",", ""));
        s = groups.appendTail(out).toString();
        Matcher numbers = NUMBER.matcher(s);
        out.setLength(0);
        while (numbers.find()) {
            String value = number(numbers.group(2), numbers.group(3));
            switch (numbers.group(1)) {
                case "$": value += "ドル"; break;
                case "¥": value += "円"; break;
                case "£": value += "ポンド"; break;
                case "€": value += "ユーロ"; break;
            }
            numbers.appendReplacement(out, value);
        }
        return punctuation(numbers.appendTail(out).toString().replace('~', 'ー').replace('〜', 'ー'))
                .replace("\u3099", "").replace("\u309a", "");
    }

    private static String punctuation(String text) {
        String s = text.replace("…", "...").replace("···", "...").replace("・・・", "...");
        StringBuilder out = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); ++i) {
            char c = s.charAt(i);
            if ("：；，·・、".indexOf(c) >= 0) c = ',';
            else if ("。\n．$".indexOf(c) >= 0) c = '.';
            else if (c == '！') c = '!';
            else if (c == '？') c = '?';
            else if ("“”\"‘’（）()《》【】[]「」".indexOf(c) >= 0) c = '\'';
            else if ("˗‐‑‒–—―⁃−⎯⏤─━⸺⸻".indexOf(c) >= 0) c = '-';
            out.append(c);
        }
        return INVALID.matcher(out).replaceAll("");
    }

    private static String number(String whole, String fraction) {
        String digits = whole.replaceFirst("^0+(?!$)", "");
        StringBuilder result = new StringBuilder();
        String large = " 万億兆京垓秭穣溝澗正載極";
        boolean group = false;
        for (int i = 0; i < digits.length(); ++i) {
            int n = digits.charAt(i) - '0', place = digits.length() - 1 - i;
            if (digits.length() > large.length() * 4) {
                result.append(DIGITS.charAt(n));
                continue;
            }
            if (n > 0) {
                if (n > 1 || place % 4 == 0) result.append(DIGITS.charAt(n));
                if (place % 4 != 0) result.append(" 十百千".charAt(place % 4));
                group = true;
            }
            if (place % 4 == 0 && group) {
                if (place > 0) result.append(large.charAt(place / 4));
                group = false;
            }
        }
        if (result.length() == 0) result.append('零');
        if (fraction != null) {
            fraction = fraction.replaceFirst("0+$", "");
            if (!fraction.isEmpty()) result.append('点');
            for (int i = 0; i < fraction.length(); ++i) result.append(DIGITS.charAt(fraction.charAt(i) - '0'));
        }
        return result.toString();
    }

    private String readEnglish(String word) {
        if (word.length() > 64) throw new IllegalArgumentException("Oversized English word");
        String[] reading = analyze(directory, word, true);
        if (reading == null) return word;
        StringBuilder katakana = new StringBuilder();
        for (int i = 0; i < reading.length; i += 2) {
            if ("フィラー".equals(reading[i])) return loanword(word);
            katakana.append(reading[i + 1].replace("’", ""));
        }
        return katakana.length() == 0 ? word : katakana.toString();
    }

    // Binary search the UTF-8 lexicon on disk to avoid retaining its 200k entries.
    private String loanword(String word) {
        String key = word.toLowerCase(Locale.ROOT);
        File file = new File(directory, "english.tsv");
        if (!file.isFile()) return word;
        try (RandomAccessFile data = new RandomAccessFile(file, "r")) {
            long low = 0, high = data.length();
            while (low < high) {
                long mid = (low + high) >>> 1;
                data.seek(mid);
                if (mid > low) data.readLine();
                long pos = data.getFilePointer();
                if (pos >= high) {
                    pos = low;
                    data.seek(pos);
                }
                String row = data.readLine();
                if (row == null) break;
                int tab = row.indexOf('\t');
                if (tab < 1) break;
                int comparison = row.substring(0, tab).compareTo(key);
                if (comparison < 0) low = data.getFilePointer();
                else if (comparison > 0) high = pos;
                else return new String(row.substring(tab + 1).getBytes(StandardCharsets.ISO_8859_1),
                        StandardCharsets.UTF_8);
            }
        } catch (IOException ignored) {
            // Open JTalk can still spell the original English word.
        }
        return word;
    }
}
