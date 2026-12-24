// Metadata contract between the generated per-instrument headers and the
// generic C++ VST3 runtime. See native/vst3/scripts/generate.mjs.
#pragma once

#include <cstdint>

namespace instrum_gen {

enum ParamKind : int {
  kParamNumber = 0,
  kParamEnum = 1,
  kParamBoolean = 2,
};

struct InstrumParamMeta {
  const char* key;
  const char* name;
  const char* unit;
  int kind;
  double minValue;
  double maxValue;
  double defaultValue;
  double step;
  int optionCount;
  const char* const* options;
  const char* description;
};

struct InstrumPluginMeta {
  const char* id;
  const char* name;
  const char* bundleFile;
  const char* version;
  uint32_t uid[4];
  const InstrumParamMeta* params;
  int paramCount;
  const char* const* articulations;
  const char* const* articulationLabels;
  int articulationCount;
  int defaultArticulation;
  double tailSeconds;
};

/** VST3 parameter id used for the articulation list (instrument params use 0..paramCount-1). */
static constexpr int kArticulationParamId = 4096;
static constexpr int kMaxVoices = 16;

} // namespace instrum_gen
