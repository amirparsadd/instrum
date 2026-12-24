// Locates files shipped inside a .vst3 bundle and reads them.
#pragma once

#include <string>

namespace instrum {

/** Absolute path of a file next to the plugin executable or in <bundle>/Contents/Resources, or "" if missing. */
std::string findResourcePath(const char* fileName);

/** Read a whole file as text, or return "" on failure. */
std::string readTextFile(const std::string& path);

/** Directory that contains the plugin binary (for diagnostics). */
std::string moduleDirectory();

} // namespace instrum
