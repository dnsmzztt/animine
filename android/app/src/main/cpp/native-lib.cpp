// Avvia Node (nodejs-mobile) dentro il processo dell'app.
#include <jni.h>
#include <fcntl.h>
#include <unistd.h>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "node.h"

namespace {

// L'output di Node va in un file scritto subito su disco: se Node si ferma, il motivo resta leggibile
// (anche su una TV, dove l'app lo mostra a schermo) invece di perdersi in un buffer.
void redirectOutput(const char *path) {
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_APPEND, 0600);
    if (fd < 0) return;
    dup2(fd, STDOUT_FILENO);
    dup2(fd, STDERR_FILENO);
    close(fd);
    setvbuf(stdout, nullptr, _IONBF, 0);
    setvbuf(stderr, nullptr, _IONBF, 0);
}

}  // namespace

extern "C" JNIEXPORT jint JNICALL
Java_it_anymine_app_NodeRuntime_startNode(JNIEnv *env, jclass, jstring logPath, jobjectArray arguments) {
    // libuv vuole tutti gli argomenti in un unico blocco di memoria contiguo.
    jsize count = env->GetArrayLength(arguments);
    std::vector<std::string> values;
    size_t total = 0;
    for (jsize i = 0; i < count; i++) {
        auto item = static_cast<jstring>(env->GetObjectArrayElement(arguments, i));
        const char *text = env->GetStringUTFChars(item, nullptr);
        values.emplace_back(text);
        total += values.back().size() + 1;
        env->ReleaseStringUTFChars(item, text);
        env->DeleteLocalRef(item);
    }
    char *block = static_cast<char *>(calloc(total, 1));
    std::vector<char *> argv;
    char *cursor = block;
    for (const auto &value : values) {
        memcpy(cursor, value.c_str(), value.size());
        argv.push_back(cursor);
        cursor += value.size() + 1;
    }
    const char *log = env->GetStringUTFChars(logPath, nullptr);
    redirectOutput(log);
    env->ReleaseStringUTFChars(logPath, log);
    return node::Start(static_cast<int>(argv.size()), argv.data());
}
