// Generic Instrum VST3 instrument: one instance wraps one built-in Instrum
// instrument. The notes are rendered by the bundled JavaScript engine (running
// on a worker thread) and mixed by the audio thread from pre-rendered buffers.
#pragma once

#include "public.sdk/source/vst/vstsinglecomponenteffect.h"

#include "plugin_meta_types.h"
#include "render_worker.h"

#include <array>
#include <memory>
#include <string>
#include <vector>

namespace instrum {

using Steinberg::int32;

class InstrumPlugin : public Steinberg::Vst::SingleComponentEffect {
public:
  explicit InstrumPlugin(const instrum_gen::InstrumPluginMeta* meta);
  ~InstrumPlugin() override;

  //--- IPluginBase
  Steinberg::tresult PLUGIN_API initialize(Steinberg::FUnknown* context) override;
  Steinberg::tresult PLUGIN_API terminate() override;

  //--- IComponent
  Steinberg::tresult PLUGIN_API setActive(Steinberg::TBool state) override;
  Steinberg::tresult PLUGIN_API setState(Steinberg::IBStream* state) override;
  Steinberg::tresult PLUGIN_API getState(Steinberg::IBStream* state) override;

  //--- IAudioProcessor
  Steinberg::tresult PLUGIN_API setupProcessing(Steinberg::Vst::ProcessSetup& setup) override;
  Steinberg::tresult PLUGIN_API setProcessing(Steinberg::TBool state) override;
  Steinberg::tresult PLUGIN_API process(Steinberg::Vst::ProcessData& data) override;
  Steinberg::tresult PLUGIN_API canProcessSampleSize(Steinberg::int32 symbolicSampleSize) override;
  Steinberg::uint32 PLUGIN_API getTailSamples() override;

  //--- IEditController
  Steinberg::tresult PLUGIN_API setParamNormalized(Steinberg::Vst::ParamID tag, Steinberg::Vst::ParamValue value) override;

  //--- FUnknown
  Steinberg::tresult PLUGIN_API queryInterface(const Steinberg::TUID iid, void** obj) override;
  OBJ_METHODS(InstrumPlugin, SingleComponentEffect)
  REFCOUNT_METHODS(SingleComponentEffect)

private:
  static constexpr double kInitialHoldGate = 0.5; // seconds rendered when a note starts
  static constexpr double kExtendMargin = 0.2;    // seconds of safety margin before extending
  static constexpr double kMaxHoldGate = 16.0;    // longest note held before it simply rings out
  static constexpr int kFadeFrames = 512;         // crossfade when a voice buffer is swapped (~10 ms at 48 kHz)

  struct Voice {
    bool inUse = false;
    bool started = false;   // a buffer is installed and playing
    bool everStarted = false;
    bool released = false;  // note-off seen
    bool failed = false;    // engine error: do not extend further
    int note = -1;
    int channel = 0;
    int32 pitchKey = -1;
    uint64_t age = 0;
    uint64_t version = 0;   // job id of the newest outstanding async render (0 = none)
    int64_t releaseFrameIndex = 0; // position in the release buffer where the gate ends
    RenderRequest request;
    double requestedGate = 0; // gate of the newest (or in-flight) hold render
    std::shared_ptr<const AudioBuffer> audio;
    int64_t pos = 0;           // next frame to play from `audio`
    std::shared_ptr<const AudioBuffer> fading; // previous buffer, crossfaded after a swap
    int64_t fadeLeft = 0;
    int64_t fadeTotal = 0;
  };

  void registerParameters();
  std::string buildParamsJson() const;
  int articulationIndex() const;
  const char* articulationId() const;

  void resetVoices();
  Voice* pickVoice();
  void beginNoteOn(int channel, int pitch, float velocity, bool offline);
  void beginNoteOff(int channel, int pitch, bool offline);
  void releaseVoice(Voice& voice, bool offline);
  void applyOutcome(Voice& voice, uint64_t jobId, bool async, RenderOutcome&& outcome);
  void submitExtension(Voice& voice);
  void renderSegment(int from, int to, bool offline);
  void mixVoice(Voice& voice, int from, int to);
  void drainAsyncResults();
  void clearOutputs(Steinberg::Vst::ProcessData& data);

  const instrum_gen::InstrumPluginMeta* meta_ = nullptr;
  std::vector<Steinberg::Vst::ParamValue> paramNorm_;
  std::vector<Steinberg::Vst::ParamValue> paramDefaultNorm_;
  Steinberg::Vst::ParamValue articulationNorm_ = 0.0;

  std::unique_ptr<RenderWorker> worker_;
  std::array<Voice, instrum_gen::kMaxVoices> voices_ {};
  std::vector<float> mixL_, mixR_;
  uint64_t jobCounter_ = 0;
  uint64_t voiceAge_ = 0;
  double sampleRate_ = 48000.0;
  int32 maxBlockSize_ = 0;
  bool offlineNoticeLogged_ = false;
  std::string lastError_;
};

} // namespace instrum
