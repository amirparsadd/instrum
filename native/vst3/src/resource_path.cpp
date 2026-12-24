#include "resource_path.h"

#include <cstdio>
#include <cstdlib>
#include <string>
#include <sys/stat.h>

#if defined(__APPLE__) || defined(__linux__)
#include <dlfcn.h>
#endif

namespace instrum {

namespace {

bool isFile(const std::string& path) {
  struct stat info {};
  return stat(path.c_str(), &info) == 0 && S_ISREG(info.st_mode);
}

} // namespace

std::string moduleDirectory() {
#if defined(__APPLE__) || defined(__linux__)
  Dl_info info {};
  if (dladdr(reinterpret_cast<void*>(&moduleDirectory), &info) != 0 && info.dli_fname) {
    std::string path(info.dli_fname);
    const auto slash = path.find_last_of('/');
    if (slash != std::string::npos) return path.substr(0, slash);
  }
#endif
  return {};
}

std::string findResourcePath(const char* fileName) {
  if (!fileName || !*fileName) return {};
  const std::string name(fileName);
  // Test/development override: point straight at a directory with the bundle JS files.
  if (const char* env = std::getenv("INSTRUM_VST3_RESOURCES"); env && *env) {
    std::string candidate = std::string(env) + "/" + name;
    if (isFile(candidate)) return candidate;
  }
  const std::string dir = moduleDirectory();
  if (dir.empty()) return {};
  // macOS:   X.vst3/Contents/MacOS/X            → ../Resources/<file>
  // Linux:   X.vst3/Contents/<arch>/X.so        → ../Resources/<file>
  // flat:    <dir>/X.so                          → <dir>/<file>
  for (const std::string& candidate : { dir + "/../Resources/" + name, dir + "/Resources/" + name, dir + "/" + name }) {
    if (isFile(candidate)) return candidate;
  }
  return {};
}

std::string readTextFile(const std::string& path) {
  if (path.empty()) return {};
  std::FILE* file = std::fopen(path.c_str(), "rb");
  if (!file) return {};
  std::string contents;
  char chunk[16384];
  size_t read = 0;
  while ((read = std::fread(chunk, 1, sizeof(chunk), file)) > 0) contents.append(chunk, read);
  std::fclose(file);
  return contents;
}

} // namespace instrum
