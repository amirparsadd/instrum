// Per-plugin factory entry. Compiled once per instrument with
// generated/meta/<cident>/plugin_meta.h on the include path, so every
// .vst3 exports its own class id, name and metadata.
#include "public.sdk/source/main/pluginfactory.h"
#include "pluginterfaces/base/funknown.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"

#include "plugin.h"
#include "plugin_meta.h"

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace {

FUnknown* createInstrumInstance(void* /*context*/) {
  return static_cast<IAudioProcessor*>(new instrum::InstrumPlugin(&instrum_gen::kPlugin));
}

const FUID kInstrumProcessorUid(instrum_gen::kPlugin.uid[0], instrum_gen::kPlugin.uid[1], instrum_gen::kPlugin.uid[2],
                                instrum_gen::kPlugin.uid[3]);

} // namespace

BEGIN_FACTORY_DEF("Instrum", "https://github.com/amirparsadd/instrum", "mailto:hello@instrum.invalid")

DEF_CLASS2(INLINE_UID_FROM_FUID(kInstrumProcessorUid),
           PClassInfo::kManyInstances, // cardinality
           kVstAudioEffectClass,       // component category
           instrum_gen::kPlugin.name,  // plugin name shown in hosts
           0,                          // class flags (single component, not distributable)
           PlugType::kInstrumentSynth, // sub-categories
           instrum_gen::kPlugin.version,
           kVstVersionString,
           createInstrumInstance)

END_FACTORY
