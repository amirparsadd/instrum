#pragma once

#include <string>
#include <vector>

namespace instrum {

/** Write interleaved channels as a 32-bit IEEE float WAV file. */
bool writeFloatWav(const std::string& path, const std::vector<std::vector<float>>& channels, int sampleRate,
                   std::string& error);

} // namespace instrum
