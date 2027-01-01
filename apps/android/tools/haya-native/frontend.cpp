#include <jni.h>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>
#include <mecab.h>
#include <njd.h>
#include <jpcommon.h>
#include <text2mecab.h>
#include <mecab2njd.h>
#include <njd2jpcommon.h>
#include <njd_set_pronunciation.h>
#include <njd_set_accent_phrase.h>
#include <njd_set_accent_type.h>
#include <njd_set_digit.h>
#include <njd_set_unvoiced_vowel.h>
#include <njd_set_long_vowel.h>

namespace {
struct Frontend {
    Mecab mecab{};
    NJD njd{};
    JPCommon common{};
    Frontend() {
        Mecab_initialize(&mecab);
        NJD_initialize(&njd);
        JPCommon_initialize(&common);
    }
    ~Frontend() {
        JPCommon_clear(&common);
        NJD_clear(&njd);
        Mecab_clear(&mecab);
    }
};

bool put(JNIEnv* env, jobjectArray output, int index, const char* value) {
    jstring s = env->NewStringUTF(value);
    if (!s) return false;
    env->SetObjectArrayElement(output, index, s);
    env->DeleteLocalRef(s);
    return !env->ExceptionCheck();
}
}

// One pass keeps the model's per-character alignment and pitch labels in sync.
// For a standalone English token, only its POS and reading are needed.
extern "C" JNIEXPORT jobjectArray JNICALL Java_luna_HayaJapanese_analyze(
        JNIEnv* env, jclass, jstring dir, jstring input, jboolean readingOnly) {
    if (!dir || !input || env->GetStringUTFLength(input) > 768) return nullptr;
    Frontend f;
    const char* path = env->GetStringUTFChars(dir, nullptr);
    if (!path) return nullptr;
    bool loaded = Mecab_load(&f.mecab, path);
    env->ReleaseStringUTFChars(dir, path);
    if (!loaded) return nullptr;
    std::vector<char> text(32768);
    const char* chars = env->GetStringUTFChars(input, nullptr);
    if (!chars) return nullptr;
    text2mecab(text.data(), chars);
    env->ReleaseStringUTFChars(input, chars);
    if (!Mecab_analysis(&f.mecab, text.data())) return nullptr;
    mecab2njd(&f.njd, Mecab_get_feature(&f.mecab), Mecab_get_size(&f.mecab));
    njd_set_pronunciation(&f.njd);
    njd_set_digit(&f.njd);
    njd_set_accent_phrase(&f.njd);
    njd_set_accent_type(&f.njd);
    njd_set_unvoiced_vowel(&f.njd);
    njd_set_long_vowel(&f.njd);

    auto stringClass = env->FindClass("java/lang/String");
    if (!stringClass) return nullptr;
    int words = 0;
    for (auto* n = f.njd.head; n; n = n->next) ++words;
    if (readingOnly) {
        auto result = env->NewObjectArray(words * 2, stringClass, nullptr);
        if (!result) return nullptr;
        int i = 0;
        for (auto* n = f.njd.head; n; n = n->next) {
            if (!put(env, result, i++, NJDNode_get_pos(n)) ||
                !put(env, result, i++, NJDNode_get_pron(n))) return nullptr;
        }
        return result;
    }

    // As in JPCommon_make_label, but count each NJD node's newly emitted phones.
    // Punctuation contributes no spoken phones. JPCommon merges those into pau,
    // so Java reconstructs the original punctuation from the node surfaces.
    njd2jpcommon(&f.common, &f.njd);
    auto* label = f.common.label = static_cast<JPCommonLabel*>(calloc(1, sizeof(JPCommonLabel)));
    if (!label) return nullptr;
    JPCommonLabel_initialize(label);
    std::vector<int> counts;
    for (auto* node = f.common.head; node; node = node->next) {
        auto* before = label->phoneme_tail;
        JPCommonLabel_push_word(label, node->pron, node->pos, node->ctype, node->cform,
                                node->acc, node->chain_flag);
        int count = 0;
        for (auto* p = before ? before->next : label->phoneme_head; p; p = p->next)
            if (std::strcmp(p->phoneme, "pau") != 0) ++count;
        counts.push_back(count);
    }
    if (counts.size() != static_cast<size_t>(words) || !label->phoneme_head) return nullptr;
    JPCommonLabel_make(label);
    auto result = env->NewObjectArray(1 + words * 2 + label->size, stringClass, nullptr);
    if (!result || !put(env, result, 0, std::to_string(words).c_str())) return nullptr;
    int i = 0;
    for (auto* n = f.njd.head; n; n = n->next, ++i) {
        if (!put(env, result, 1 + i * 2, NJDNode_get_string(n)) ||
            !put(env, result, 2 + i * 2, std::to_string(counts[i]).c_str())) return nullptr;
    }
    for (i = 0; i < label->size; ++i)
        if (!put(env, result, 1 + words * 2 + i, label->feature[i])) return nullptr;
    return result;
}
