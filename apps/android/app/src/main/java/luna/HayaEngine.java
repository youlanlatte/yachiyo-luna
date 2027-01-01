package luna;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.LongBuffer;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

/** Single-speaker HayaKoe JP-Extra, on-device CPU. Reuse one instance for successive turns. */
public final class HayaEngine implements AutoCloseable {
    private static final class Ort { static final OrtEnvironment ENV = OrtEnvironment.getEnvironment(); }
    private static final int HIDDEN = 1024;
    private final HayaJapanese japanese;
    private final HayaTokenizer tokenizer;
    private final float[] style = new float[256];
    private final OrtSession bert;
    private final OrtSession synth;
    private final ScheduledThreadPoolExecutor watchdog;
    private boolean closed;

    public HayaEngine(File directory) throws IOException, OrtException {
        tokenizer = new HayaTokenizer(directory);
        byte[] raw = Files.readAllBytes(new File(directory, "style.f32").toPath());
        if (raw.length != style.length * 4) throw new IOException("Invalid HayaKoe Neutral style");
        ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(style);
        for (float v : style) if (!Float.isFinite(v)) throw new IOException("Invalid HayaKoe style");
        japanese = new HayaJapanese(directory);
        bert = open(new File(directory, "bert_q8.onnx"));
        try {
            synth = open(new File(directory, "synthesizer.onnx"));
        } catch (OrtException | RuntimeException | Error failure) {
            bert.close();
            throw failure;
        }
        watchdog = new ScheduledThreadPoolExecutor(1, task -> {
            Thread thread = new Thread(task, "HayaKoe-cancel");
            thread.setDaemon(true);
            return thread;
        });
        watchdog.setRemoveOnCancelPolicy(true);
    }

    private static OrtSession open(File path) throws OrtException, IOException {
        if (!path.isFile()) throw new IOException("Missing " + path.getName());
        try (OrtSession.SessionOptions options = new OrtSession.SessionOptions()) {
            options.setIntraOpNumThreads(Math.min(4, Runtime.getRuntime().availableProcessors()));
            options.setInterOpNumThreads(1);
            options.addConfigEntry("session.intra_op.allow_spinning", "0");
            options.setMemoryPatternOptimization(false);
            // Preserve the mapped Q8 weights instead of retaining a second, packed copy.
            options.addConfigEntry("session.disable_prepacking", "1");
            // Load from a path, leaving external weights out of the Java heap.
            return Ort.ENV.createSession(path.getAbsolutePath(), options);
        }
    }

    private static void check(BooleanSupplier cancel) {
        if (cancel.getAsBoolean() || Thread.currentThread().isInterrupted()) {
            throw new CancellationException("HayaKoe cancelled");
        }
    }

    // A single native synthesis call can take seconds. Flag the same run options from a
    // separate thread to stop it mid-graph. Serialize the last flag with freeing its JNI handle.
    private final class Call implements AutoCloseable {
        final OrtSession.RunOptions options;
        final ScheduledFuture<?> poll;
        private boolean done;

        Call(BooleanSupplier cancel) throws OrtException {
            options = new OrtSession.RunOptions();
            try {
                options.addRunConfigEntry("memory.enable_memory_arena_shrinkage", "cpu:0");
                poll = watchdog.scheduleWithFixedDelay(() -> {
                    if (!cancel.getAsBoolean()) return;
                    synchronized (this) {
                        if (!done) {
                            try { options.setTerminate(true); }
                            catch (OrtException ignored) { /* checked again on the synthesis thread */ }
                        }
                    }
                }, 25, 25, TimeUnit.MILLISECONDS);
            } catch (OrtException | RuntimeException failure) {
                options.close();
                throw failure;
            }
        }

        @Override public synchronized void close() {
            done = true;
            poll.cancel(false);
            options.close();
        }
    }

    private static final class Feed implements AutoCloseable {
        final Map<String, OnnxTensor> inputs = new HashMap<>();
        void put(String name, long[] values, long... dims) throws OrtException {
            inputs.put(name, OnnxTensor.createTensor(Ort.ENV, LongBuffer.wrap(values), dims));
        }
        void put(String name, float[] values, long... dims) throws OrtException {
            inputs.put(name, OnnxTensor.createTensor(Ort.ENV, FloatBuffer.wrap(values), dims));
        }
        void scalar(String name, float value) throws OrtException {
            put(name, new float[]{value}, 1);
        }
        float[] run(OrtSession session, String output, OrtSession.RunOptions options) throws OrtException {
            try (OrtSession.Result result = session.run(inputs, Collections.singleton(output), options)) {
                FloatBuffer values = ((OnnxTensor) result.get(0)).getFloatBuffer();
                float[] array = new float[values.remaining()];
                values.get(array);
                return array;
            }
        }
        @Override public void close() {
            for (OnnxTensor tensor : inputs.values()) tensor.close();
        }
    }

    private float[] infer(HayaTokenizer.Input g, float speed, BooleanSupplier cancel)
            throws IOException, OrtException {
        try (Call call = new Call(cancel)) {
            int n = g.tokens.length;
            long[] mask = new long[n];
            Arrays.fill(mask, 1);
            float[] hidden;
            try (Feed f = new Feed()) {
                f.put("input_ids", g.tokens, 1, n);
                f.put("attention_mask", mask, 1, n);
                hidden = f.run(bert, "hidden_states", call.options);
            }
            check(cancel);
            int count = g.phones.length;
            try (Feed f = new Feed()) {
                f.put("x", g.phones, 1, count);
                f.put("x_lengths", new long[]{count}, 1);
                f.put("sid", new long[]{0}, 1);
                f.put("tone", g.tones, 1, count);
                f.put("language", g.languages, 1, count);
                f.put("bert", g.expand(hidden, HIDDEN), 1, HIDDEN, count);
                f.put("style_vec", style, 1, style.length);
                f.scalar("noise_scale", .6f);
                f.scalar("noise_scale_w", .8f);
                f.scalar("sdp_ratio", .2f);
                f.scalar("length_scale", 1f / speed);
                return f.run(synth, "audio", call.options);
            }
        } catch (OrtException failure) {
            check(cancel);
            throw failure;
        }
    }

    /** Select an early sentence end, a nearby clause boundary, or a Unicode-safe hard cut. */
    static int split(String text, int maxChars) {
        int lastClause = -1;
        int pos = 0;
        for (int c = 0; c < maxChars && pos < text.length(); c++) {
            int ch = text.codePointAt(pos);
            pos += Character.charCount(ch);
            if ("。！？!?\n".indexOf(ch) >= 0) {
                while (pos < text.length() && pos < maxChars && "。！？!?".indexOf(text.charAt(pos)) >= 0) pos++;
                return pos;
            }
            if ("、,， 　".indexOf(ch) >= 0) lastClause = pos;
        }
        return pos == text.length() || lastClause < pos / 4 ? pos : lastClause;
    }

    public byte[] speakLine(String text, BooleanSupplier cancel) throws IOException, OrtException {
        return speakLine(text, 1f, cancel);
    }

    /** Output is 24 kHz mono PCM16 LE. Speed is a playback multiplier, e.g. 1.1 = faster. */
    public synchronized byte[] speakLine(String text, float speed, BooleanSupplier cancel)
            throws IOException, OrtException {
        if (closed) throw new IllegalStateException("HayaKoe engine is closed");
        if (!Float.isFinite(speed) || speed <= 0) throw new IllegalArgumentException("Invalid voice speed");
        speed = Math.max(.7f, Math.min(1.5f, speed));
        check(cancel);
        String remaining = text.trim();
        ByteArrayOutputStream pcm = new ByteArrayOutputStream();
        while (!remaining.isEmpty()) {
            check(cancel);
            int limit = 36;
            HayaJapanese.Result g;
            String part;
            while (true) {
                int end = split(remaining, limit);
                part = remaining.substring(0, end);
                if (part.codePoints().noneMatch(Character::isLetterOrDigit)) { g = null; break; }
                g = japanese.process(part);
                // Kanji and numbers can expand to many more phones than the input text.
                // Bound the acoustic graph's working set even under unusually dense input.
                if (g.phones.length <= 104 && g.word2ph.length <= 512) break;
                if (limit <= 1) throw new IOException("HayaKoe pronunciation too long");
                limit /= 2;
            }
            remaining = remaining.substring(part.length()).trim();
            if (g == null || g.phones.length <= 2) continue;
            check(cancel);
            float[] wave = infer(tokenizer.encode(g), speed, cancel);
            check(cancel);
            if (pcm.size() > 0) pcm.write(new byte[3840]); // minimum 80 ms inter-phrase pause
            pcm.write(HayaPcm.convert(wave));
        }
        check(cancel);
        if (pcm.size() == 0) throw new IOException("No readable Japanese text");
        return pcm.toByteArray();
    }

    @Override public synchronized void close() throws OrtException {
        if (!closed) {
            closed = true;
            watchdog.shutdownNow();
            try { synth.close(); } finally { bert.close(); }
        }
    }
}
