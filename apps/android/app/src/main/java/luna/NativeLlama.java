package luna;
import java.util.function.BooleanSupplier;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CancellationException;

/** Serialized tokenization and inference. The model is opened once per foreground session. */
public final class NativeLlama implements AutoCloseable {
    static {
        String path=System.getProperty("luna.native");
        if(path==null)System.loadLibrary("luna_llm");else System.load(path);
    }
    private static native long open(byte[] path,int threads,boolean mmap);
    private static native void release(long handle);
    private static native int[] encode(long handle,byte[] text,boolean special);
    private static native byte[] generate(long handle,int[] input,int budget,BooleanSupplier stop,boolean auxiliary,java.util.function.Consumer<byte[]> preview);
    private static native int prefillChunk(long handle,int[] input,int from,int len);
    // 0 idle, 1 loading weights, 2 creating context, 3 ready, 4 failed
    private static native int loadStage();
    private static native float loadProgress();
    // {majflt, minflt, model-file residency ppm (-1 unknown), rss KiB}
    private static native long[] stats(long handle);
    public static int engineStage(){return loadStage();}
    public static float engineProgress(){return loadProgress();}
    private long handle;
    public final boolean mmap;
    public NativeLlama(String file){this(file,true);}
    public NativeLlama(String file,boolean mmap){
        this.mmap=mmap;
        long t=android.os.SystemClock.elapsedRealtime();
        handle=open(file.getBytes(StandardCharsets.UTF_8),Runtime.getRuntime().availableProcessors(),mmap);
        android.util.Log.i("LunaPerf","model open "+(android.os.SystemClock.elapsedRealtime()-t)+"ms mmap="+mmap);
    }
    public synchronized long[] stats(){return stats(handle);}
    public synchronized String statsLine(){
        long[] s=stats(handle);
        return "majflt="+s[0]+" minflt="+s[1]+" res="+(s[2]<0?"n/a":(s[2]/10000)+"%")+" rss="+s[3]+"KB";
    }
    private long active(){if(handle==0)throw new IllegalStateException("Closed");return handle;}
    public synchronized int[] tokens(String s,boolean special){return encode(active(),s.getBytes(StandardCharsets.UTF_8),special);}
    public synchronized String complete(int[] input,int budget,BooleanSupplier stop){
        return complete(input,budget,stop,false);
    }
    synchronized String complete(int[] input,int budget,BooleanSupplier stop,boolean auxiliary){
        return complete(input,budget,stop,auxiliary,null);
    }
    synchronized String complete(int[] input,int budget,BooleanSupplier stop,boolean auxiliary,java.util.function.Consumer<byte[]> preview){
        long t=android.os.SystemClock.elapsedRealtime();
        byte[] answer=generate(active(),input,budget,stop,auxiliary,preview);
        android.util.Log.i("LunaPerf","generate n="+input.length+" budget="+budget+" aux="+auxiliary+" ms="+(android.os.SystemClock.elapsedRealtime()-t)+" out="+(answer==null?-1:answer.length));
        if(answer==null)throw new CancellationException();
        return new String(answer,StandardCharsets.UTF_8);
    }
    public synchronized void close(){release(handle);handle=0;}
    /** Decode [from, from+len) of a prompt prefix into the KV cache; returns the accepted count or -1 when out of sync. */
    public synchronized int prefillChunk(int[] input,int from,int len){return prefillChunk(active(),input,from,len);}
}
