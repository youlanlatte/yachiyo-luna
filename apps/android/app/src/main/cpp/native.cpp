#include <jni.h>
#include "llama.h"
#include "ggml-cpu.h"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <memory>
#include <mutex>
#include <sched.h>
#include <string>
#include <stdexcept>
#include <thread>
#include <unistd.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <vector>
#include <android/log.h>

// Progress of the (single) model load, read by the app for the loading panel.
// 0 idle, 1 loading weights, 2 creating context, 3 ready, 4 failed.
static std::atomic<int> g_load_stage{0};
static std::atomic<float> g_load_progress{0.f};
static long long now_ms(){
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
}
static bool load_progress_cb(float progress,void *){
    g_load_progress.store(std::max(0.f,std::min(1.f,progress)));
    return true;
}
// Page-fault counters of the whole process: /proc/self/stat fields 10 (minflt) and 12 (majflt).
// During generate() a rising majflt delta means mmap'd weights are being read back from flash.
static bool readFaults(long &minflt,long &majflt){
    FILE *f=std::fopen("/proc/self/stat","r");
    if(!f)return false;
    char buf[1024];
    size_t n=std::fread(buf,1,sizeof(buf)-1,f);
    std::fclose(f);
    buf[n]=0;
    char *p=std::strrchr(buf,')');
    if(!p)return false;
    p+=2;
    int field=3;
    for(char *tok=std::strtok(p," ");tok&&field<=12;tok=std::strtok(nullptr," "),field++){
        if(field==10)minflt=std::atol(tok);
        else if(field==12)majflt=std::atol(tok);
    }
    return field>12;
}
// Resident set size of the process in KiB.
static long rssKb(){
    FILE *f=std::fopen("/proc/self/statm","r");
    if(!f)return -1;
    long size=0,resident=0;
    int ok=std::fscanf(f,"%ld %ld",&size,&resident);
    std::fclose(f);
    if(ok!=2)return -1;
    long ps=::sysconf(_SC_PAGESIZE);
    return resident*(ps>0?ps:4096)/1024;
}

namespace {
struct Engine {
    llama_model *model=nullptr;
    llama_context *ctx=nullptr;
    llama_context *translation=nullptr;
    ggml_threadpool *pool=nullptr;
    int threads=1;
    int main_core=-1;
    int fd=-1;
    void *probe=nullptr;
    size_t probeLen=0;
    bool mmapOn=true;
    size_t pageSize=4096;
    unsigned capacity=512;
    const llama_vocab *vocab=nullptr;
    std::vector<llama_token> prefix;
    std::vector<llama_token> auxPrefix;
    ~Engine(){
        if(probe)::munmap(probe,probeLen);
        if(translation){llama_detach_threadpool(translation);llama_free(translation);}
        if(ctx){llama_detach_threadpool(ctx);llama_free(ctx);}
        if(pool)ggml_threadpool_free(pool);
        if(model)llama_model_free(model);
        if(fd>=0)::close(fd);
    }
    // Fraction of the mapped model file that is currently resident in page cache (-1 = unknown).
    // The 1.4 GB gguf is mmap'd, so under memory pressure the kernel drops its clean pages and
    // every token has to re-read the weights from flash (~1.2 s/token instead of ~45 ms).
    double residency(){
        if(!probe||!probeLen)return -1.0;
        size_t pages=probeLen/pageSize;
        if(pages==0)return -1.0;
        std::vector<unsigned char> vec(pages);
        if(::mincore(probe,probeLen,vec.data())!=0)return -1.0;
        size_t hot=0;
        for(size_t i=0;i<pages;i++)if(vec[i]&1)hot++;
        return(double)hot/(double)pages;
    }
    // Most prompts fit in 512 tokens. Avoid allocating and clearing all 4096 KV
    // slots while the VRM and the speech decoder are also resident.
    llama_context *select(bool auxiliary,unsigned need){
        if(!auxiliary && ctx && need<=capacity)return ctx;
        auto cp=llama_context_default_params();
        cp.n_batch=128;cp.n_ubatch=64;cp.n_outputs_max=1;
        cp.flash_attn_type=LLAMA_FLASH_ATTN_TYPE_ENABLED;
        cp.type_k=GGML_TYPE_Q4_0;cp.type_v=GGML_TYPE_Q4_0;
        cp.n_threads=cp.n_threads_batch=threads;
        if(!auxiliary){
            unsigned target=512;
            while(target<need)target*=2;
            cp.n_ctx=target;
            auto *next=llama_init_from_model(model,cp);
            if(!next)throw std::runtime_error("Cannot allocate local context");
            if(ctx){llama_detach_threadpool(ctx);llama_free(ctx);}
            ctx=next;
            capacity=target;
            prefix.clear();
            if(pool)llama_attach_threadpool(ctx,pool,pool);
            return ctx;
        }
        if(!translation){
            cp.n_ctx=512;cp.n_batch=64;
            translation=llama_init_from_model(model,cp);
            if(!translation)throw std::runtime_error("Cannot allocate translation context");
            if(pool)llama_attach_threadpool(translation,pool,pool);
        }
        return translation;
    }
};
void fail(JNIEnv *env,const char *message){
    if(!env->ExceptionCheck())env->ThrowNew(env->FindClass("java/lang/IllegalStateException"),message);
}
std::string bytes(JNIEnv* env,jbyteArray data){
    std::string result(env->GetArrayLength(data),'\0');
    env->GetByteArrayRegion(data,0,(jsize)result.size(),(jbyte*)result.data());
    return result;
}
long coreMaxFreq(int cpu){
    char path[128];
    std::snprintf(path,sizeof(path),"/sys/devices/system/cpu/cpu%d/cpufreq/cpuinfo_max_freq",cpu);
    FILE *f=std::fopen(path,"r");
    if(!f)return 0;
    long khz=0;
    if(std::fscanf(f,"%ld",&khz)!=1)khz=0;
    std::fclose(f);
    return khz;
}
// Pick the fast cluster(s) so workers never land on little cores. Returns cpu ids sorted slow->fast.
std::vector<int> bigCores(){
    std::vector<std::pair<long,int>> all;
    for(int cpu=0;cpu<32;cpu++){
        long khz=coreMaxFreq(cpu);
        if(khz>0)all.emplace_back(khz,cpu);
    }
    std::vector<int> big;
    if(all.empty())return big;
    long top=0;
    for(auto &p:all)top=std::max(top,p.first);
    std::vector<std::pair<long,int>> chosen;
    for(auto &p:all)if(p.first*100>=top*85)chosen.push_back(p);
    std::sort(chosen.begin(),chosen.end());
    for(auto &p:chosen)big.push_back(p.second);
    return big;
}
void pinCurrent(int cpu){
    cpu_set_t set;
    CPU_ZERO(&set);
    CPU_SET(cpu,&set);
    sched_setaffinity(0,sizeof(set),&set);
}
struct AffinityGuard {
    bool saved=false;
    cpu_set_t previous;
    void pin(int cpu){
        if(cpu<0)return;
        CPU_ZERO(&previous);
        if(sched_getaffinity(0,sizeof(previous),&previous)==0)saved=true;
        pinCurrent(cpu);
    }
    ~AffinityGuard(){if(saved)sched_setaffinity(0,sizeof(previous),&previous);}
};
}
extern "C" JNIEXPORT jlong JNICALL Java_luna_NativeLlama_open(JNIEnv *env,jclass,jbyteArray path,jint threads,jboolean mmap){
    try{
        static std::once_flag init;
        std::call_once(init,[]{llama_backend_init();});
        auto e=std::make_unique<Engine>();
        auto mp=llama_model_default_params();
        // AUTO maps the GGUF file (read-only page cache) instead of copying 1.4 GB into anonymous
        // heap: anonymous copies get compressed into zram under memory pressure, which caused
        // 20 s+ loads and multi-second tokens. (LLAMA_LOAD_MODE_NONE meant "no mmap".)
        // Experiment arm B passes mmap=false to measure that alternative on current firmware.
        bool useMmap=mmap!=JNI_FALSE;
        e->mmapOn=useMmap;
        mp.load_mode=useMmap?LLAMA_LOAD_MODE_AUTO:LLAMA_LOAD_MODE_NONE;mp.use_extra_bufts=false;mp.n_gpu_layers=0;
        mp.progress_callback=load_progress_cb;
        mp.progress_callback_user_data=nullptr;
        g_load_stage.store(1);g_load_progress.store(0.f);
        auto file=bytes(env,path);
        long long t_load=now_ms();
        e->model=llama_model_load_from_file(file.c_str(),mp);
        if(!e->model)throw std::runtime_error("GGUF load failed");
        __android_log_print(ANDROID_LOG_INFO,"LunaPerf","native model loaded mmap=%d ms=%lld",(int)useMmap,now_ms()-t_load);
        if(useMmap){
            // A read-only mapping for diagnostics. Let the kernel handle readahead:
            // a recurring full-file pread competed with speech and foreground inference.
            e->fd=::open(file.c_str(),O_RDONLY|O_CLOEXEC);
            if(e->fd>=0){
                struct stat st{};
                long ps=::sysconf(_SC_PAGESIZE);
                e->pageSize=ps>0?(size_t)ps:4096;
                if(::fstat(e->fd,&st)==0 && st.st_size>0){
                    void *p=::mmap(nullptr,(size_t)st.st_size,PROT_READ,MAP_SHARED,e->fd,0);
                    if(p!=MAP_FAILED){e->probe=p;e->probeLen=(size_t)st.st_size;}
                }

            }
        }
        // Keep workers on the big cluster, one thread per core, main thread on the prime core.
        std::vector<int> big=bigCores();
        int wanted=std::clamp((int)threads,1,8);
        bool placed=false;
        if(big.size()>=2){
            e->threads=std::min(wanted,(int)big.size());
            e->main_core=big.back();
            placed=true;
        }else{
            e->threads=std::min(wanted,4);
        }
        g_load_stage.store(2);g_load_progress.store(0.f);
        AffinityGuard guard;
        if(placed)guard.pin(e->main_core);
        e->select(false,512);
        if(placed && e->threads>=2){
            auto tpp=ggml_threadpool_params_default(e->threads);
            for(int cpu:big)tpp.cpumask[cpu]=true;
            tpp.strict_cpu=true;
            tpp.poll=10;
            e->pool=ggml_threadpool_new(&tpp);
            if(e->pool)llama_attach_threadpool(e->ctx,e->pool,e->pool);
        }
        e->vocab=llama_model_get_vocab(e->model);
        g_load_stage.store(3);g_load_progress.store(1.f);
        return reinterpret_cast<jlong>(e.release());
    }catch(const std::exception &e){g_load_stage.store(4);fail(env,e.what());return 0;}
}
extern "C" JNIEXPORT jint JNICALL Java_luna_NativeLlama_loadStage(JNIEnv *,jclass){
    return g_load_stage.load();
}
// {majflt, minflt, model-file residency ppm (-1 = unknown/no probe), rss KiB} for the acceptance harness.
extern "C" JNIEXPORT jlongArray JNICALL Java_luna_NativeLlama_stats(JNIEnv *env,jclass,jlong h){
    jlong out[4]={-1,-1,-1,rssKb()};
    long mn=0,mj=0;
    if(readFaults(mn,mj)){out[0]=mj;out[1]=mn;}
    if(h){
        auto &e=*reinterpret_cast<Engine*>(h);
        double r=e.residency();
        if(r>=0)out[2]=(jlong)(r*1000000.0);
    }
    auto arr=env->NewLongArray(4);
    if(arr)env->SetLongArrayRegion(arr,0,4,out);
    return arr;
}
extern "C" JNIEXPORT jfloat JNICALL Java_luna_NativeLlama_loadProgress(JNIEnv *,jclass){
    return g_load_progress.load();
}
extern "C" JNIEXPORT void JNICALL Java_luna_NativeLlama_release(JNIEnv *,jclass,jlong h){
    delete reinterpret_cast<Engine*>(h);
}
extern "C" JNIEXPORT jintArray JNICALL Java_luna_NativeLlama_encode(JNIEnv *env,jclass,jlong h,jbyteArray input,jboolean special){
    try{
        auto &e=*reinterpret_cast<Engine*>(h);
        auto s=bytes(env,input);
        std::vector<llama_token> ids(s.size()+8);
        int n=llama_tokenize(e.vocab,s.data(),(int)s.size(),ids.data(),(int)ids.size(),false,special);
        if(n<0)throw std::runtime_error("Tokenization failed");
        auto arr=env->NewIntArray(n);
        if(arr)env->SetIntArrayRegion(arr,0,n,ids.data());
        return arr;
    }catch(const std::exception &e){fail(env,e.what());return nullptr;}
}
extern "C" JNIEXPORT jbyteArray JNICALL Java_luna_NativeLlama_generate(JNIEnv *env,jclass,jlong h,jintArray input,jint budget,jobject stop,jboolean auxiliary,jobject listener){
    auto &e=*reinterpret_cast<Engine*>(h);
    llama_context *ctx=nullptr;
    auto &prefix=auxiliary?e.auxPrefix:e.prefix;
    auto reset=[&](){prefix.clear();if(ctx)llama_memory_clear(llama_get_memory(ctx),false);};
    try{
        int n=env->GetArrayLength(input);
        int limit=auxiliary?512:4096;
        if(n<=0||n>=limit||budget<1||budget>limit-n)throw std::runtime_error("Local context overflow");
        ctx=e.select(auxiliary,n+budget);
        jmethodID preview=nullptr;
        if(listener){
            preview=env->GetMethodID(env->GetObjectClass(listener),"accept","(Ljava/lang/Object;)V");
            if(!preview)return nullptr;
        }
        auto shouldStop=env->GetMethodID(env->GetObjectClass(stop),"getAsBoolean","()Z");
        if(!shouldStop)return nullptr;
        std::vector<llama_token> ids(n);
        env->GetIntArrayRegion(input,0,n,ids.data());
        // Retain KV only for the exact common prefix. Re-evaluate the last token for logits.
        size_t kept=0;
        while(kept+1<ids.size() && kept<prefix.size() && ids[kept]==prefix[kept])++kept;
        if(!kept||!llama_memory_seq_rm(llama_get_memory(ctx),0,(int)kept,-1)){reset();kept=0;}
        prefix.resize(kept);
        AffinityGuard guard;
        if(e.pool&&e.main_core>=0)guard.pin(e.main_core);
        using Sampler=std::unique_ptr<llama_sampler,decltype(&llama_sampler_free)>;
        Sampler sampler(llama_sampler_init_greedy(),llama_sampler_free);
        std::string answer;
        long long t_begin=now_ms(),t_prefill=0;
        long f_min0=0,f_maj0=0,f_min1=0,f_maj1=0;
        readFaults(f_min0,f_maj0);
        int generated=0;
        long long lastUpdate=0;
        for(int i=0;i<budget;i++){
            while(prefix.size()<ids.size()){
                if(env->CallBooleanMethod(stop,shouldStop)||env->ExceptionCheck())return nullptr;
                auto pos=prefix.size();
                int len=(int)std::min<size_t>(128,ids.size()-pos);
                llama_batch batch=llama_batch_get_one(ids.data()+pos,len);
                if(llama_decode(ctx,batch)!=0)throw std::runtime_error("Local decode failed");
                prefix.insert(prefix.end(),ids.begin()+pos,ids.begin()+pos+len);
            }
            if(i==0)t_prefill=now_ms();
            auto token=llama_sampler_sample(sampler.get(),ctx,-1);
            if(llama_vocab_is_eog(e.vocab,token))break;
            char buf[1024];
            int size=llama_token_to_piece(e.vocab,token,buf,sizeof(buf),0,false);
            if(size<0)throw std::runtime_error("Local token too long");
            answer.append(buf,size);
            ids.push_back(token);
            generated++;
            if(auxiliary && answer.size()>1 && answer.back()=='\n' && answer.find_first_not_of(" \r\n")!=std::string::npos)break;
            // Deliver a snapshot, including all bytes so a split UTF-8 sequence is recoverable.
            if(preview && (generated==1 || now_ms()-lastUpdate>=75 || (size==3 &&
                    (!memcmp(buf,"。",3)||!memcmp(buf,"！",3)||!memcmp(buf,"？",3))))){
                auto chunk=env->NewByteArray((jsize)answer.size());
                if(!chunk)return nullptr;
                env->SetByteArrayRegion(chunk,0,(jsize)answer.size(),(jbyte*)answer.data());
                env->CallVoidMethod(listener,preview,chunk);
                env->DeleteLocalRef(chunk);
                if(env->ExceptionCheck())return nullptr;
                lastUpdate=now_ms();
            }
        }
        long long t_end=now_ms();
        readFaults(f_min1,f_maj1);
        double res=e.residency();
        __android_log_print(ANDROID_LOG_INFO,"LunaPerf","native aux=%d prompt=%zu prefill=%lldms decode=%lldms gen=%d majflt=%+ld minflt=%+ld res=%d%% rss=%ldKB",
            (int)auxiliary,prefix.size(),t_prefill-t_begin,(t_end-t_prefill)>0?t_end-t_prefill:0,generated,
            f_maj1-f_maj0,f_min1-f_min0,res<0?-1:(int)(res*100.0),rssKb());
        auto result=env->NewByteArray((jsize)answer.size());
        if(result)env->SetByteArrayRegion(result,0,(jsize)answer.size(),(jbyte*)answer.data());
        return result;
    }catch(const std::exception &err){reset();fail(env,err.what());return nullptr;}
}
// KV priming: append one chunk of a known prompt prefix to the main context. The app splits the
// prefix into small chunks so a user message arriving mid-prime can cancel it between chunks.
extern "C" JNIEXPORT jint JNICALL Java_luna_NativeLlama_prefillChunk(JNIEnv *env,jclass,jlong h,jintArray input,jint from,jint len){
    try{
        auto &e=*reinterpret_cast<Engine*>(h);
            int n=env->GetArrayLength(input);
        if(from<0||len<=0||len>128||from+len>n)return 0;
        std::vector<llama_token> ids(len);
        env->GetIntArrayRegion(input,from,len,ids.data());
        if(from==0 && !e.prefix.empty()){
            std::vector<llama_token> wanted(n);
            env->GetIntArrayRegion(input,0,n,wanted.data());
            size_t common=0;
            while(common<wanted.size() && common<e.prefix.size() && wanted[common]==e.prefix[common])++common;
            if(common==wanted.size())return n;
            if(common>0 && llama_memory_seq_rm(llama_get_memory(e.ctx),0,(int)common,-1)){
                e.prefix.resize(common);
                return (jint)common;
            }
        }
        if((int)e.prefix.size()!=from){
            // Out of sync with what was primed before: restart from an empty cache.
            llama_memory_clear(llama_get_memory(e.ctx),false);
            e.prefix.clear();
            if(from!=0)return -1;
        }
        AffinityGuard guard;
        if(e.pool&&e.main_core>=0)guard.pin(e.main_core);
        llama_batch batch=llama_batch_get_one(ids.data(),len);
        if(llama_decode(e.ctx,batch)!=0){
            e.prefix.clear();
            llama_memory_clear(llama_get_memory(e.ctx),false);
            throw std::runtime_error("Local prefill failed");
        }
        e.prefix.insert(e.prefix.end(),ids.begin(),ids.end());
        return len;
    }catch(const std::exception &err){fail(env,err.what());return 0;}
}