package luna;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Locale;
import java.util.concurrent.CancellationException;

/** Standalone desktop smoke test for the same Java classes compiled into Android. */
public final class HayaBench {
    static final String[] LINES = {
            "こんばんは、月見ヤチヨです。",
            "今日はどんな一日だった？",
            "ねえ、窓の外を見て。月がきれいだよ。",
            "彩葉も、きっと喜ぶと思うな。",
            "それじゃあ、また明日ね。"
    };

    static void wave(Path path, byte[] pcm) throws IOException {
        ByteBuffer wave = ByteBuffer.allocate(44 + pcm.length).order(ByteOrder.LITTLE_ENDIAN);
        wave.putInt(0x46464952).putInt(pcm.length + 36).putInt(0x45564157);
        wave.putInt(0x20746d66).putInt(16).putShort((short) 1).putShort((short) 1);
        wave.putInt(24000).putInt(48000).putShort((short) 2).putShort((short) 16);
        wave.putInt(0x61746164).putInt(pcm.length).put(pcm);
        Files.write(path, wave.array());
    }

    static double elapsed(long start) { return (System.nanoTime() - start) / 1e9; }

    public static void main(String[] args) throws Exception {
        Locale.setDefault(Locale.ROOT);
        File dir = new File(args[0]);
        Path out = Files.createDirectories(Path.of(args[1]));
        String[] lines = args.length < 3 ? LINES : Files.readAllLines(Path.of(args[2])).toArray(new String[0]);
        float speed = args.length < 4 ? 1f : Float.parseFloat(args[3]);
        ByteArrayOutputStream all = new ByteArrayOutputStream();
        double duration = 0, wall = 0;
        long start = System.nanoTime();
        try (HayaEngine engine = new HayaEngine(dir)) {
            System.out.printf("Load %.3f s%n", elapsed(start));
            for (int i = 0; i < lines.length; i++) {
                start = System.nanoTime();
                byte[] raw = engine.speakLine(lines[i], speed, () -> false);
                double seconds = raw.length / 48000.0;
                double runtime = elapsed(start);
                duration += seconds;
                wall += runtime;
                int peak = 0;
                double energy = 0;
                ByteBuffer samples = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN);
                while (samples.hasRemaining()) {
                    int v = samples.getShort();
                    energy += (double) v * v;
                    peak = Math.max(peak, Math.abs(v));
                }
                double rms = Math.sqrt(2 * energy / raw.length) / 32768;
                System.out.printf("%02d %.3f s  render %.3f s  RTF %.3f  peak %d  RMS %.4f  %s%n",
                        i + 1, seconds, runtime, runtime / seconds, peak, rms, lines[i]);
                if (seconds < .1 || peak >= 32767 || rms < .001) throw new AssertionError("Bad waveform");
                wave(out.resolve(String.format("%02d.wav", i + 1)), raw);
                if (i > 0) all.write(new byte[16800]);
                all.write(raw);
            }
            System.out.printf("Total %.3f s  render %.3f s  RTF %.3f%n", duration, wall, wall / duration);
            wave(out.resolve("HayaKoe-preview.wav"), all.toByteArray());
            long since = System.nanoTime();
            try {
                engine.speakLine(lines[0], () -> elapsed(since) >= .08);
                throw new AssertionError("Expected interrupt");
            } catch (CancellationException expected) {
                System.out.printf("Cancelled %.3f s after launch%n", elapsed(since));
            }
            if (engine.speakLine(lines[0], () -> false).length == 0) throw new AssertionError("No recovery");
            System.out.println("Reuse after cancellation OK");
        }
    }
}
