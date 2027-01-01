package luna;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/** 44.1 kHz floats -> 24 kHz little-endian PCM16 for the shared playback/lip-sync path. */
final class HayaPcm {
    private static final int L = 80, M = 147, TAPS = 64;
    private static final float[][] KERNEL = filters();

    // Blackman-windowed sinc lowpass. The 80 fractional positions repeat after 147 input frames.
    private static float[][] filters() {
        float[][] result = new float[L][TAPS];
        double cutoff = 2.0 * 10500 / 44100;
        for (int p = 0; p < L; p++) {
            double sum = 0;
            for (int j = 0; j < TAPS; j++) {
                double t = j - (TAPS / 2 - 1) - (double) p / L;
                double a = Math.PI * t;
                double w = .42 + .5 * Math.cos(2 * a / TAPS) + .08 * Math.cos(4 * a / TAPS);
                result[p][j] = (float) (w * (t == 0 ? cutoff : Math.sin(a * cutoff) / a));
                sum += result[p][j];
            }
            for (int j = 0; j < TAPS; j++) result[p][j] /= sum;
        }
        return result;
    }

    static byte[] convert(float[] source) throws IOException {
        int count = (int) (((long) source.length * L + M / 2) / M);
        float[] pcm = new float[count];
        float peak = 0;
        int offset = 0, phase = 0;
        for (int i = 0; i < count; i++) {
            float[] kernel = KERNEL[phase];
            int start = offset - TAPS / 2 + 1;
            int end = Math.min(TAPS, source.length - start);
            float v = 0;
            for (int j = Math.max(0, -start); j < end; j++) v += source[start + j] * kernel[j];
            pcm[i] = v;
            peak = Math.max(peak, Math.abs(v));
            phase += M;
            offset += phase / L;
            phase %= L;
        }
        if (!Float.isFinite(peak) || peak < 0.0001f) throw new IOException("Empty HayaKoe audio");
        ByteBuffer buf = ByteBuffer.allocate(count * 2).order(ByteOrder.LITTLE_ENDIAN);
        // One gain per phrase with headroom, 4 ms ramp at both cuts. Never gate voiced tails.
        float gain = 29190f / peak;
        for (int i = 0; i < count; i++) {
            float edge = Math.min(96, Math.min(i, count - i - 1)) / 96f;
            buf.putShort((short) Math.round(pcm[i] * gain * edge * edge * (3 - 2 * edge)));
        }
        return buf.array();
    }
}
