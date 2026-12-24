#include "wav_writer.h"

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

namespace instrum {

namespace {

void put16(std::vector<uint8_t>& out, uint16_t value) {
  out.push_back(static_cast<uint8_t>(value & 0xff));
  out.push_back(static_cast<uint8_t>((value >> 8) & 0xff));
}
void put32(std::vector<uint8_t>& out, uint32_t value) {
  out.push_back(static_cast<uint8_t>(value & 0xff));
  out.push_back(static_cast<uint8_t>((value >> 8) & 0xff));
  out.push_back(static_cast<uint8_t>((value >> 16) & 0xff));
  out.push_back(static_cast<uint8_t>((value >> 24) & 0xff));
}
void putTag(std::vector<uint8_t>& out, const char* tag) {
  for (int i = 0; i < 4; ++i) out.push_back(static_cast<uint8_t>(tag[i]));
}

} // namespace

bool writeFloatWav(const std::string& path, const std::vector<std::vector<float>>& channels, int sampleRate,
                   std::string& error) {
  if (channels.empty() || channels[0].empty()) {
    error = "no audio to write";
    return false;
  }
  const size_t frames = channels[0].size();
  for (const auto& channel : channels) {
    if (channel.size() != frames) {
      error = "channel length mismatch";
      return false;
    }
  }
  const uint16_t channelCount = static_cast<uint16_t>(channels.size());
  const uint32_t dataBytes = static_cast<uint32_t>(frames * channelCount * sizeof(float));

  std::vector<uint8_t> file;
  file.reserve(44 + dataBytes);
  putTag(file, "RIFF");
  put32(file, 36 + dataBytes);
  putTag(file, "WAVE");
  putTag(file, "fmt ");
  put32(file, 16);
  put16(file, 3); // IEEE float
  put16(file, channelCount);
  put32(file, static_cast<uint32_t>(sampleRate));
  put32(file, static_cast<uint32_t>(sampleRate * channelCount * sizeof(float)));
  put16(file, static_cast<uint16_t>(channelCount * sizeof(float)));
  put16(file, 32);
  putTag(file, "data");
  put32(file, dataBytes);
  for (size_t frame = 0; frame < frames; ++frame) {
    for (uint16_t channel = 0; channel < channelCount; ++channel) {
      const float sample = channels[channel][frame];
      uint32_t bits = 0;
      std::memcpy(&bits, &sample, sizeof(bits));
      put32(file, bits);
    }
  }

  std::FILE* handle = std::fopen(path.c_str(), "wb");
  if (!handle) {
    error = "cannot open " + path + " for writing";
    return false;
  }
  const size_t written = std::fwrite(file.data(), 1, file.size(), handle);
  std::fclose(handle);
  if (written != file.size()) {
    error = "failed to write " + path;
    return false;
  }
  return true;
}

} // namespace instrum
