#include "plugin.h"
#include "resource_path.h"

#include "base/source/fstreamer.h"
#include "pluginterfaces/base/ibstream.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivstparameterchanges.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <utility>

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace instrum {

namespace {

constexpr int32 kStateMagic = 0x494E5350; // "INSP"
constexpr int32 kStateVersion = 1;

/** ASCII/UTF-8 (treated as Latin-1) → VST3 UTF-16 String128. Parameter metadata is ASCII. */
void toTChar(const char* source, String128 target) {
  size_t i = 0;
  if (source) {
    for (; source[i] != '\0' && i < 127; ++i) target[i] = static_cast<TChar>(static_cast<unsigned char>(source[i]));
  }
  target[i] = 0;
}

std::string escapeJson(const std::string& text) {
  std::string out;
  out.reserve(text.size() + 4);
  for (const char c : text) {
    if (c == '"' || c == '\\') out.push_back('\\');
    out.push_back(c);
  }
  return out;
}

} // namespace

InstrumPlugin::InstrumPlugin(const instrum_gen::InstrumPluginMeta* meta) : meta_(meta) {}

InstrumPlugin::~InstrumPlugin() { worker_.reset(); }

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

tresult PLUGIN_API InstrumPlugin::initialize(FUnknown* context) {
  const tresult result = SingleComponentEffect::initialize(context);
  if (result != kResultOk) return result;

  static const TChar kOutputName[] = {'O', 'u', 't', 'p', 'u', 't', 0};
  static const TChar kEventName[] = {'M', 'I', 'D', 'I', ' ', 'I', 'n', 0};
  addAudioOutput(kOutputName, SpeakerArr::kStereo);
  addEventInput(kEventName, 16);

  registerParameters();
  return kResultOk;
}

tresult PLUGIN_API InstrumPlugin::terminate() {
  worker_.reset();
  resetVoices();
  return SingleComponentEffect::terminate();
}

void InstrumPlugin::registerParameters() {
  paramNorm_.assign(static_cast<size_t>(meta_->paramCount), 0.0);
  paramDefaultNorm_.assign(static_cast<size_t>(meta_->paramCount), 0.0);

  for (int i = 0; i < meta_->paramCount; ++i) {
    const auto& p = meta_->params[i];
    String128 title {};
    toTChar(p.name && *p.name ? p.name : p.key, title);
    const ParamID id = static_cast<ParamID>(i);

    if (p.kind == instrum_gen::kParamNumber) {
      // Instrum's `step` is a cosmetic UI hint on a real-valued range, so the VST3
      // parameter stays continuous (RangeParameter's discrete mode only supports
      // unit steps starting at min).
      String128 unit {};
      const bool hasUnit = p.unit && *p.unit;
      if (hasUnit) toTChar(p.unit, unit);
      auto* param = new RangeParameter(title, id, hasUnit ? unit : nullptr, p.minValue, p.maxValue, p.defaultValue,
                                       kStepCountContinuous, ParameterInfo::kCanAutomate);
      parameters.addParameter(param);
      paramNorm_[static_cast<size_t>(i)] = param->getNormalized();
      paramDefaultNorm_[static_cast<size_t>(i)] = paramNorm_[static_cast<size_t>(i)];
    } else if (p.kind == instrum_gen::kParamBoolean) {
      auto* param = new RangeParameter(title, id, nullptr, 0.0, 1.0, p.defaultValue > 0.5 ? 1.0 : 0.0, 1, ParameterInfo::kCanAutomate);
      parameters.addParameter(param);
      paramNorm_[static_cast<size_t>(i)] = param->getNormalized();
      paramDefaultNorm_[static_cast<size_t>(i)] = paramNorm_[static_cast<size_t>(i)];
    } else {
      auto* param = new StringListParameter(title, id, nullptr, ParameterInfo::kCanAutomate | ParameterInfo::kIsList);
      for (int o = 0; o < p.optionCount; ++o) {
        String128 label {};
        toTChar(p.options[o], label);
        param->appendString(label);
      }
      const int defaultIndex = std::clamp(static_cast<int>(std::lround(p.defaultValue)), 0, std::max(0, p.optionCount - 1));
      const ParamValue norm = p.optionCount > 1 ? static_cast<ParamValue>(defaultIndex) / (p.optionCount - 1) : 0.0;
      param->setNormalized(norm);
      param->getInfo().defaultNormalizedValue = norm;
      parameters.addParameter(param);
      paramNorm_[static_cast<size_t>(i)] = norm;
      paramDefaultNorm_[static_cast<size_t>(i)] = norm;
    }
  }

  // Articulation selector (not part of the instrument's own variables).
  static const TChar kArticulationTitle[] = {'A', 'r', 't', 'i', 'c', 'u', 'l', 'a', 't', 'i', 'o', 'n', 0};
  auto* articulation = new StringListParameter(kArticulationTitle, static_cast<ParamID>(instrum_gen::kArticulationParamId), nullptr,
                                              ParameterInfo::kCanAutomate | ParameterInfo::kIsList);
  for (int a = 0; a < meta_->articulationCount; ++a) {
    String128 label {};
    toTChar(meta_->articulationLabels[a], label);
    articulation->appendString(label);
  }
  const int count = std::max(1, meta_->articulationCount);
  const int defaultIndex = std::clamp(meta_->defaultArticulation, 0, count - 1);
  const ParamValue norm = count > 1 ? static_cast<ParamValue>(defaultIndex) / (count - 1) : 0.0;
  articulation->setNormalized(norm);
  articulation->getInfo().defaultNormalizedValue = norm;
  parameters.addParameter(articulation);
  articulationNorm_ = norm;
}

tresult PLUGIN_API InstrumPlugin::setActive(TBool state) {
  resetVoices();
  if (!state) {
    worker_.reset();
    return kResultOk;
  }

  jobCounter_ = 0;
  voiceAge_ = 0;
  offlineNoticeLogged_ = false;
  lastError_.clear();

  const std::string path = findResourcePath(meta_->bundleFile);
  const std::string script = path.empty() ? std::string() : readTextFile(path);
  if (script.empty()) {
    std::fprintf(stderr, "[Instrum] %s: engine bundle \"%s\" was not found next to the plugin; staying silent\n", meta_->id,
                 meta_->bundleFile);
    return kResultOk;
  }

  worker_ = std::make_unique<RenderWorker>(script);
  worker_->start();
  if (!worker_->loaded()) {
    std::fprintf(stderr, "[Instrum] %s: JavaScript engine failed to load: %s\n", meta_->id, worker_->loadError().c_str());
  }
  return kResultOk;
}

tresult PLUGIN_API InstrumPlugin::setupProcessing(ProcessSetup& setup) {
  const tresult result = SingleComponentEffect::setupProcessing(setup);
  if (result != kResultOk) return result;
  sampleRate_ = setup.sampleRate > 0 ? setup.sampleRate : 48000.0;
  maxBlockSize_ = std::max<int32>(1, setup.maxSamplesPerBlock);
  mixL_.assign(static_cast<size_t>(maxBlockSize_), 0.0f);
  mixR_.assign(static_cast<size_t>(maxBlockSize_), 0.0f);
  return kResultOk;
}

tresult PLUGIN_API InstrumPlugin::setProcessing(TBool /*state*/) { return kResultOk; }

tresult PLUGIN_API InstrumPlugin::canProcessSampleSize(int32 symbolicSampleSize) {
  if (symbolicSampleSize == kSample32 || symbolicSampleSize == kSample64) return kResultTrue;
  return kResultFalse;
}

uint32 PLUGIN_API InstrumPlugin::getTailSamples() {
  const double frames = std::max(0.0, meta_->tailSeconds) * sampleRate_;
  return static_cast<uint32>(std::min(frames, static_cast<double>(kInfiniteTail - 1)));
}

// ---------------------------------------------------------------------------
// Parameters & state
// ---------------------------------------------------------------------------

tresult PLUGIN_API InstrumPlugin::setParamNormalized(ParamID tag, ParamValue value) {
  if (!std::isfinite(static_cast<double>(value))) value = 0.0;
  value = std::clamp<ParamValue>(value, 0.0, 1.0);
  if (tag < static_cast<ParamID>(paramNorm_.size())) {
    paramNorm_[static_cast<size_t>(tag)] = value;
  } else if (tag == static_cast<ParamID>(instrum_gen::kArticulationParamId)) {
    articulationNorm_ = value;
  } else {
    return kResultFalse;
  }
  return SingleComponentEffect::setParamNormalized(tag, value);
}

int InstrumPlugin::articulationIndex() const {
  const int count = meta_->articulationCount;
  if (count <= 1) return 0;
  return std::clamp(static_cast<int>(std::lround(articulationNorm_ * (count - 1))), 0, count - 1);
}

const char* InstrumPlugin::articulationId() const { return meta_->articulations[articulationIndex()]; }

std::string InstrumPlugin::buildParamsJson() const {
  // Only send values that differ from the defaults. Some instruments treat the
  // mere presence of a parameter differently (e.g. `fret: 0` on the guitars means
  // "this fret was explicitly chosen"), so defaults must stay implicit.
  std::string json = "{";
  bool first = true;
  for (int i = 0; i < meta_->paramCount; ++i) {
    const auto& p = meta_->params[i];
    const ParamValue norm = paramNorm_[static_cast<size_t>(i)];
    const ParamValue defaultNorm = paramDefaultNorm_[static_cast<size_t>(i)];
    if (std::fabs(norm - defaultNorm) <= 1e-9) continue;
    if (!first) json += ',';
    first = false;
    json += '"';
    json += escapeJson(p.key);
    json += "\":";
    if (p.kind == instrum_gen::kParamBoolean) {
      json += norm >= 0.5 ? "true" : "false";
    } else if (p.kind == instrum_gen::kParamEnum) {
      const int index = p.optionCount > 1 ? std::clamp(static_cast<int>(std::lround(norm * (p.optionCount - 1))), 0, p.optionCount - 1) : 0;
      json += '"';
      json += escapeJson(p.options[index]);
      json += '"';
    } else {
      const double actual = p.minValue + norm * (p.maxValue - p.minValue);
      char buffer[48];
      std::snprintf(buffer, sizeof(buffer), "%.9g", actual);
      json += buffer;
    }
  }
  json += '}';
  return json;
}

tresult PLUGIN_API InstrumPlugin::getState(IBStream* stream) {
  if (!stream) return kInvalidArgument;
  IBStreamer writer(stream, kLittleEndian);
  if (!writer.writeInt32(kStateMagic) || !writer.writeInt32(kStateVersion)) return kResultFalse;
  for (const ParamValue value : paramNorm_) {
    if (!writer.writeDouble(value)) return kResultFalse;
  }
  if (!writer.writeDouble(articulationNorm_)) return kResultFalse;
  return kResultOk;
}

tresult PLUGIN_API InstrumPlugin::setState(IBStream* stream) {
  if (!stream) return kInvalidArgument;
  IBStreamer reader(stream, kLittleEndian);
  int32 magic = 0;
  int32 version = 0;
  if (!reader.readInt32(magic) || !reader.readInt32(version)) return kResultFalse;
  if (magic != kStateMagic || version != kStateVersion) return kResultFalse;
  for (size_t i = 0; i < paramNorm_.size(); ++i) {
    double value = 0.0;
    if (!reader.readDouble(value)) return kResultFalse;
    setParamNormalized(static_cast<ParamID>(i), value);
  }
  double articulation = 0.0;
  if (!reader.readDouble(articulation)) return kResultFalse;
  setParamNormalized(static_cast<ParamID>(instrum_gen::kArticulationParamId), articulation);
  return kResultOk;
}

tresult PLUGIN_API InstrumPlugin::queryInterface(const TUID iid, void** obj) {
  return SingleComponentEffect::queryInterface(iid, obj);
}

// ---------------------------------------------------------------------------
// Voices
// ---------------------------------------------------------------------------

void InstrumPlugin::resetVoices() {
  for (auto& voice : voices_) voice = Voice {};
}

InstrumPlugin::Voice* InstrumPlugin::pickVoice() {
  for (auto& voice : voices_) {
    if (!voice.inUse) return &voice;
  }
  Voice* oldest = &voices_[0];
  for (auto& voice : voices_) {
    if (voice.age < oldest->age) oldest = &voice;
  }
  return oldest;
}

void InstrumPlugin::beginNoteOn(int channel, int pitch, float velocity, bool offline) {
  if (!worker_ || velocity <= 0.0f) return;

  // Retrigger: release voices still holding the same key.
  for (auto& voice : voices_) {
    if (voice.inUse && !voice.released && voice.note == pitch && voice.channel == channel) releaseVoice(voice, offline);
  }

  Voice* slot = pickVoice();
  Voice fresh;
  fresh.inUse = true;
  fresh.note = pitch;
  fresh.channel = channel;
  fresh.age = ++voiceAge_;
  fresh.request.note = pitch;
  fresh.request.velocity = std::clamp(velocity, 0.0f, 1.0f);
  fresh.request.articulation = articulationId();
  fresh.request.paramsJson = buildParamsJson();
  fresh.request.sampleRate = static_cast<int>(std::lround(sampleRate_));
  fresh.request.gate = kInitialHoldGate;
  fresh.requestedGate = kInitialHoldGate;
  uint32_t seed = static_cast<uint32_t>(pitch) * 2654435761u ^ static_cast<uint32_t>(std::lround(fresh.request.velocity * 127.0f)) * 40503u ^
                  static_cast<uint32_t>(fresh.age * 2246822519u);
  fresh.request.seed = seed == 0 ? 1u : seed;
  *slot = std::move(fresh);

  if (offline) {
    RenderOutcome outcome = worker_->renderSync(slot->request);
    applyOutcome(*slot, 0, false, std::move(outcome));
  } else {
    slot->version = ++jobCounter_;
    worker_->submit(slot->version, slot->request);
  }
}

void InstrumPlugin::beginNoteOff(int channel, int pitch, bool offline) {
  for (auto& voice : voices_) {
    if (voice.inUse && !voice.released && voice.note == pitch && voice.channel == channel) releaseVoice(voice, offline);
  }
}

void InstrumPlugin::releaseVoice(Voice& voice, bool offline) {
  if (!voice.inUse || voice.released) return;
  voice.released = true;
  if (!worker_) return;

  double heldSeconds = static_cast<double>(voice.pos) / sampleRate_;
  if (heldSeconds < 0.01) heldSeconds = 0.01;
  voice.releaseFrameIndex = static_cast<int64_t>(std::llround(heldSeconds * sampleRate_));
  RenderRequest request = voice.request;
  request.gate = heldSeconds;

  if (offline) {
    RenderOutcome outcome = worker_->renderSync(request);
    applyOutcome(voice, 0, false, std::move(outcome));
  } else {
    voice.version = ++jobCounter_;
    worker_->submit(voice.version, std::move(request));
  }
}

void InstrumPlugin::submitExtension(Voice& voice) {
  if (!worker_ || voice.failed || voice.released || voice.version != 0) return;
  const double nextGate = std::min(kMaxHoldGate, std::max(voice.requestedGate * 2.0, voice.requestedGate + 0.5));
  if (nextGate <= voice.requestedGate) return;
  voice.requestedGate = nextGate;
  RenderRequest request = voice.request;
  request.gate = nextGate;
  voice.version = ++jobCounter_;
  worker_->submit(voice.version, std::move(request));
}

void InstrumPlugin::applyOutcome(Voice& voice, uint64_t jobId, bool async, RenderOutcome&& outcome) {
  if (!voice.inUse) return;
  if (async) {
    if (jobId != voice.version) return; // stale render (superseded by a newer job or a reused voice)
    voice.version = 0;
  }

  if (!outcome.ok || !outcome.buffer || outcome.buffer->frames() == 0) {
    if (!outcome.error.empty() && outcome.error != lastError_) {
      lastError_ = outcome.error;
      std::fprintf(stderr, "[Instrum] %s: %s\n", meta_->id, outcome.error.c_str());
    }
    voice.failed = true;
    if (!voice.started) voice.inUse = false;
    return;
  }
  voice.failed = false;
  std::shared_ptr<const AudioBuffer> incoming = std::move(outcome.buffer);

  if (!voice.started) {
    if (voice.released && voice.everStarted) {
      // The voice ran out while the release render was in flight; the old buffer already played its tail.
      voice.inUse = false;
      return;
    }
    voice.audio = std::move(incoming);
    if (!voice.everStarted) voice.pos = 0; // a brand-new note always starts from its attack
    voice.everStarted = true;
    voice.started = true;
    if (voice.pos >= voice.audio->frames()) voice.pos = voice.audio->frames() - 1;
    return;
  }

  // Swap the playing buffer for a newer render. A release that is applied exactly at its gate
  // continues the same timeline (the held samples are identical), so it needs no crossfade.
  // Late renders (realtime hosts) and hold extensions are crossfaded over a few frames.
  const int64_t oldFrames = voice.audio ? voice.audio->frames() : 0;
  const int64_t newFrames = incoming->frames();
  const bool exactReleaseContinuation = voice.released && voice.pos <= voice.releaseFrameIndex + 1;
  if (!exactReleaseContinuation && voice.audio && voice.pos >= 0 && voice.pos < oldFrames && voice.pos < newFrames) {
    voice.fading = voice.audio;
    voice.fadeTotal = std::min<int64_t>(kFadeFrames, std::min(oldFrames - voice.pos, newFrames - voice.pos));
    voice.fadeLeft = voice.fadeTotal;
  } else {
    voice.fading.reset();
    voice.fadeLeft = 0;
    voice.fadeTotal = 0;
  }
  voice.audio = std::move(incoming);
  if (voice.pos >= newFrames) voice.started = false;
}

void InstrumPlugin::drainAsyncResults() {
  if (!worker_) return;
  std::vector<AsyncRenderResult> results;
  worker_->collect(results);
  for (auto& result : results) {
    for (auto& voice : voices_) {
      if (voice.inUse && voice.version == result.jobId) {
        applyOutcome(voice, result.jobId, true, std::move(result.outcome));
        break;
      }
    }
  }
}

void InstrumPlugin::mixVoice(Voice& voice, int from, int to) {
  float* outL = mixL_.data();
  float* outR = mixR_.data();
  for (int i = from; i < to; ++i) {
    if (!voice.started || !voice.audio || voice.pos >= voice.audio->frames()) {
      // Waiting for the first buffer keeps the timeline at 0; waiting for a later render keeps counting.
      if (voice.everStarted) ++voice.pos;
      continue;
    }
    const size_t index = static_cast<size_t>(voice.pos) * 2;
    float left = voice.audio->data[index];
    float right = voice.audio->data[index + 1];
    if (voice.fadeLeft > 0 && voice.fading && voice.pos < voice.fading->frames()) {
      const float alpha = 1.0f - static_cast<float>(voice.fadeLeft) / static_cast<float>(voice.fadeTotal);
      left = voice.fading->data[index] * (1.0f - alpha) + left * alpha;
      right = voice.fading->data[index + 1] * (1.0f - alpha) + right * alpha;
      --voice.fadeLeft;
    }
    outL[i] += left;
    outR[i] += right;
    ++voice.pos;
    if (voice.pos >= voice.audio->frames()) {
      if (voice.released) {
        if (voice.version == 0) voice.inUse = false;
        else voice.started = false;
      } else {
        voice.started = false; // let a pending extension resume from the counted position
        if (voice.version == 0 && !voice.failed) voice.fadeLeft = 0;
      }
    }
  }
}

void InstrumPlugin::renderSegment(int from, int to, bool offline) {
  if (to <= from || !worker_) return;
  const int64_t lookahead = static_cast<int64_t>(to - from) + static_cast<int64_t>(kExtendMargin * sampleRate_);

  for (auto& voice : voices_) {
    if (!voice.inUse || voice.failed) continue;
    if (offline) {
      // Offline/prefetch: extend synchronously so the render is sample-accurate.
      while (voice.started && !voice.released && voice.requestedGate < kMaxHoldGate) {
        const int64_t gateFrames = static_cast<int64_t>(std::llround(voice.requestedGate * sampleRate_));
        if (gateFrames - voice.pos >= lookahead) break;
        const double previous = voice.requestedGate;
        voice.requestedGate = std::min(kMaxHoldGate, std::max(previous * 2.0, previous + 0.5));
        if (voice.requestedGate <= previous) break;
        RenderRequest request = voice.request;
        request.gate = voice.requestedGate;
        RenderOutcome outcome = worker_->renderSync(request);
        applyOutcome(voice, 0, false, std::move(outcome));
        if (!voice.inUse || voice.failed || !voice.started || voice.released) break;
      }
    } else if (voice.started && !voice.released && voice.version == 0) {
      const int64_t gateFrames = static_cast<int64_t>(std::llround(voice.requestedGate * sampleRate_));
      if (voice.requestedGate < kMaxHoldGate && gateFrames - voice.pos < lookahead) submitExtension(voice);
    }
  }

  for (auto& voice : voices_) {
    if (voice.inUse) mixVoice(voice, from, to);
  }
}

// ---------------------------------------------------------------------------
// Audio process
// ---------------------------------------------------------------------------

void InstrumPlugin::clearOutputs(ProcessData& data) {
  for (int32 busIndex = 0; busIndex < data.numOutputs; ++busIndex) {
    AudioBusBuffers& bus = data.outputs[busIndex];
    for (int32 channel = 0; channel < bus.numChannels; ++channel) {
      if (data.symbolicSampleSize == kSample32) {
        if (bus.channelBuffers32 && bus.channelBuffers32[channel]) {
          std::memset(bus.channelBuffers32[channel], 0, static_cast<size_t>(data.numSamples) * sizeof(Sample32));
        }
      } else {
        if (bus.channelBuffers64 && bus.channelBuffers64[channel]) {
          std::memset(bus.channelBuffers64[channel], 0, static_cast<size_t>(data.numSamples) * sizeof(Sample64));
        }
      }
    }
  }
}

tresult PLUGIN_API InstrumPlugin::process(ProcessData& data) {
  clearOutputs(data);
  if (data.numSamples <= 0 || data.numOutputs <= 0) return kResultOk;
  if (!worker_ || !worker_->loaded() || mixL_.empty()) return kResultOk;

  const int32 frames = std::min<int32>(data.numSamples, static_cast<int32>(mixL_.size()));
  if (frames <= 0) return kResultOk;
  std::fill(mixL_.begin(), mixL_.begin() + frames, 0.0f);
  std::fill(mixR_.begin(), mixR_.begin() + frames, 0.0f);

  // 1. Parameter changes (last value of each queue wins for this block).
  if (IParameterChanges* changes = data.inputParameterChanges) {
    const int32 count = changes->getParameterCount();
    for (int32 i = 0; i < count; ++i) {
      IParamValueQueue* queue = changes->getParameterData(i);
      if (!queue) continue;
      const int32 points = queue->getPointCount();
      if (points <= 0) continue;
      int32 sampleOffset = 0;
      ParamValue value = 0.0;
      if (queue->getPoint(points - 1, sampleOffset, value) == kResultTrue) setParamNormalized(queue->getParameterId(), value);
    }
  }

  const bool offline = data.processMode != kRealtime;
  if (!offline) drainAsyncResults();

  // 2. MIDI events, rendered sample-accurately per block segment.
  int32 cursor = 0;
  if (IEventList* events = data.inputEvents) {
    const int32 count = events->getEventCount();
    for (int32 i = 0; i < count; ++i) {
      Event event {};
      if (events->getEvent(i, event) != kResultOk) continue;
      if (event.type != Event::kNoteOnEvent && event.type != Event::kNoteOffEvent) continue;
      const int32 offset = std::clamp<int32>(event.sampleOffset, cursor, frames);
      if (offset > cursor) {
        renderSegment(cursor, offset, offline);
        cursor = offset;
      }
      if (event.type == Event::kNoteOnEvent) {
        beginNoteOn(event.noteOn.channel, event.noteOn.pitch, event.noteOn.velocity, offline);
      } else {
        beginNoteOff(event.noteOff.channel, event.noteOff.pitch, offline);
      }
    }
  }
  if (cursor < frames) renderSegment(cursor, frames, offline);

  // 3. Copy the mixed block to the host's output buffers.
  AudioBusBuffers& bus = data.outputs[0];
  const int32 channels = std::min<int32>(bus.numChannels, 2);
  if (data.symbolicSampleSize == kSample32) {
    for (int32 channel = 0; channel < channels; ++channel) {
      float* destination = bus.channelBuffers32[channel];
      if (!destination) continue;
      const float* source = channel == 0 ? mixL_.data() : mixR_.data();
      std::memcpy(destination, source, static_cast<size_t>(frames) * sizeof(float));
    }
  } else {
    for (int32 channel = 0; channel < channels; ++channel) {
      double* destination = bus.channelBuffers64[channel];
      if (!destination) continue;
      const float* source = channel == 0 ? mixL_.data() : mixR_.data();
      for (int32 i = 0; i < frames; ++i) destination[i] = static_cast<double>(source[i]);
    }
  }
  return kResultOk;
}

} // namespace instrum
