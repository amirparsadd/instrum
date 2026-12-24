// instrum-host — headless VST3 host helper for Instrum.
//
//   instrum-host scan    [--path dir]... [--json]
//   instrum-host inspect <bundle.vst3 | name> [--class substr] [--json]
//   instrum-host render  <bundle.vst3 | name> --events <events.json> --out <out.wav>
//                        [--sample-rate 48000] [--block 256] [--seconds n]
//                        [--param id=normalized]... [--state state.bin]
//                        [--class substr] [--json]
//
// <bundle.vst3 | name>: a path to a .vst3 bundle, or a case-insensitive
// substring of a plugin / class / bundle name looked up in the standard VST3
// folders (~/Library/Audio/Plug-Ins/VST3, /Library/Audio/Plug-Ins/VST3 and
// $INSTRUM_VST3_PATH colon-separated entries), plus any --path directories.

#include "json.h"
#include "wav_writer.h"

#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/hosting/module.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include "public.sdk/source/vst/hosting/plugprovider.h"
#include "public.sdk/source/common/memorystream.h"
#include "public.sdk/source/vst/hosting/eventlist.h"

#include "pluginterfaces/base/funknownimpl.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivstcomponent.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivstparameterchanges.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <optional>
#include <sstream>
#include <string>
#include <vector>
#include <unistd.h>

#ifndef INSTRUM_HOST_VERSION
#define INSTRUM_HOST_VERSION "0.0.0"
#endif

using namespace Steinberg;
using namespace Steinberg::Vst;
namespace fs = std::filesystem;
namespace hosting = VST3::Hosting;

namespace {

// Third-party plugins sometimes print banners/debug output to stdout while they load
// or process (JUCE plugins are notorious). The host protocol uses stdout for JSON, so
// plugin activity is wrapped in this guard: fd 1 is redirected to stderr until the
// guard is destroyed (or reset()).
struct ScopedStdoutToStderr {
  int saved = -1;
  ScopedStdoutToStderr() {
    std::fflush(stdout);
    std::cout.flush();
    saved = dup(STDOUT_FILENO);
    if (saved >= 0) dup2(STDERR_FILENO, STDOUT_FILENO);
  }
  void reset() {
    if (saved >= 0) {
      std::fflush(stdout);
      std::cout.flush();
      dup2(saved, STDOUT_FILENO);
      close(saved);
      saved = -1;
    }
  }
  ~ScopedStdoutToStderr() { reset(); }
  ScopedStdoutToStderr(const ScopedStdoutToStderr&) = delete;
  ScopedStdoutToStderr& operator=(const ScopedStdoutToStderr&) = delete;
};

// ---------------------------------------------------------------------------
// Small text helpers
// ---------------------------------------------------------------------------

std::string lower(std::string text) {
  std::transform(text.begin(), text.end(), text.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  return text;
}

std::string trim(const std::string& text) {
  const auto begin = text.find_first_not_of(" \t\r\n");
  if (begin == std::string::npos) return {};
  const auto end = text.find_last_not_of(" \t\r\n");
  return text.substr(begin, end - begin + 1);
}

std::string utf16ToUtf8(const TChar* source, size_t maxChars = 128) {
  std::string out;
  if (!source) return out;
  for (size_t i = 0; i < maxChars && source[i] != 0; ++i) {
    uint32_t c = static_cast<uint16_t>(source[i]);
    if (c >= 0xD800 && c <= 0xDBFF && i + 1 < maxChars) {
      const uint32_t low = static_cast<uint16_t>(source[i + 1]);
      if (low >= 0xDC00 && low <= 0xDFFF) {
        c = 0x10000 + ((c - 0xD800) << 10) + (low - 0xDC00);
        ++i;
      }
    }
    if (c < 0x80) {
      out.push_back(static_cast<char>(c));
    } else if (c < 0x800) {
      out.push_back(static_cast<char>(0xC0 | (c >> 6)));
      out.push_back(static_cast<char>(0x80 | (c & 0x3F)));
    } else if (c < 0x10000) {
      out.push_back(static_cast<char>(0xE0 | (c >> 12)));
      out.push_back(static_cast<char>(0x80 | ((c >> 6) & 0x3F)));
      out.push_back(static_cast<char>(0x80 | (c & 0x3F)));
    } else {
      out.push_back(static_cast<char>(0xF0 | (c >> 18)));
      out.push_back(static_cast<char>(0x80 | ((c >> 12) & 0x3F)));
      out.push_back(static_cast<char>(0x80 | ((c >> 6) & 0x3F)));
      out.push_back(static_cast<char>(0x80 | (c & 0x3F)));
    }
  }
  return out;
}

std::string jsonString(const std::string& text) { return "\"" + instrum::json::escape(text) + "\""; }

std::string cidToHex(const TUID& cid) {
  std::string out;
  char buffer[8];
  for (int i = 0; i < 16; ++i) {
    std::snprintf(buffer, sizeof(buffer), "%02X", static_cast<unsigned char>(cid[i]));
    out += buffer;
  }
  return out;
}

bool readFile(const std::string& path, std::string& out, std::string& error) {
  std::ifstream stream(path, std::ios::binary);
  if (!stream) {
    error = "cannot open " + path;
    return false;
  }
  std::stringstream buffer;
  buffer << stream.rdbuf();
  out = buffer.str();
  return true;
}

void printError(const std::string& message) { std::fprintf(stderr, "instrum-host: %s\n", message.c_str()); }

// Global host context handed to plugins.
HostApplication& hostContext() {
  static HostApplication context;
  return context;
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

std::vector<std::string> searchPaths(const std::vector<std::string>& extra) {
  std::vector<std::string> paths = extra;
  if (const char* env = std::getenv("INSTRUM_VST3_PATH"); env && *env) {
    std::stringstream stream(env);
    std::string item;
    while (std::getline(stream, item, ':')) {
      if (!item.empty()) paths.push_back(item);
    }
  }
  if (const char* home = std::getenv("HOME"); home && *home) paths.push_back(std::string(home) + "/Library/Audio/Plug-Ins/VST3");
  paths.push_back("/Library/Audio/Plug-Ins/VST3");
  return paths;
}

std::vector<std::string> findBundles(const std::vector<std::string>& directories) {
  std::vector<std::string> bundles;
  for (const auto& directory : directories) {
    std::error_code ec;
    if (!fs::is_directory(directory, ec)) continue;
    for (const auto& entry : fs::directory_iterator(directory, fs::directory_options::skip_permission_denied, ec)) {
      if (ec) break;
      const auto name = entry.path().filename().string();
      const auto extension = entry.path().extension().string();
      if (extension == ".vst3") {
        std::string canonical = entry.path().string();
        std::error_code resolved;
        const auto target = fs::weakly_canonical(entry.path(), resolved);
        if (!resolved) canonical = target.string();
        bundles.push_back(canonical);
      }
    }
  }
  std::sort(bundles.begin(), bundles.end());
  bundles.erase(std::unique(bundles.begin(), bundles.end()), bundles.end());
  return bundles;
}

// ---------------------------------------------------------------------------
// Plugin loading
// ---------------------------------------------------------------------------

struct LoadedPlugin {
  hosting::Module::Ptr module;
  std::optional<hosting::ClassInfo> classInfo;
  IPtr<PlugProvider> provider;
  IPtr<IComponent> component;
  IPtr<IEditController> controller;
  IPtr<IAudioProcessor> processor;
  std::string bundlePath;
};

bool loadPlugin(const std::string& bundlePath, const std::string& classFilter, LoadedPlugin& out, std::string& error) {
  ScopedStdoutToStderr silence;
  std::string moduleError;
  auto module = hosting::Module::create(bundlePath, moduleError);
  if (!module) {
    error = "could not load " + bundlePath + (moduleError.empty() ? "" : ": " + moduleError);
    return false;
  }
  const auto factory = module->getFactory();
  std::optional<hosting::ClassInfo> chosen;
  const std::string filter = lower(classFilter);
  for (const auto& info : factory.classInfos()) {
    if (info.category() != kVstAudioEffectClass) continue;
    if (!filter.empty()) {
      if (lower(info.name()).find(filter) == std::string::npos && lower(info.subCategoriesString()).find(filter) == std::string::npos) continue;
    } else if (chosen) {
      const bool chosenIsInstrument = chosen->subCategoriesString().find("Instrument") != std::string::npos;
      const bool candidateIsInstrument = info.subCategoriesString().find("Instrument") != std::string::npos;
      if (chosenIsInstrument || !candidateIsInstrument) continue;
    }
    chosen = info;
  }
  if (!chosen) {
    error = "no audio class found in " + bundlePath + (filter.empty() ? "" : " matching \"" + classFilter + "\"");
    return false;
  }

  PluginContextFactory::instance().setPluginContext(&hostContext());
  auto provider = owned(new PlugProvider(factory, *chosen, true));
  if (!provider->initialize()) {
    error = "plugin failed to initialize: " + chosen->name();
    return false;
  }

  out.module = module;
  out.classInfo = *chosen;
  out.provider = provider;
  out.component = provider->getComponentPtr();
  out.controller = provider->getControllerPtr();
  if (!out.component) {
    error = "plugin has no component instance";
    return false;
  }
  if (!out.controller) out.controller = U::cast<IEditController>(out.component);
  out.processor = U::cast<IAudioProcessor>(out.component);
  if (!out.processor) {
    error = "plugin does not implement IAudioProcessor";
    return false;
  }
  out.bundlePath = bundlePath;
  return true;
}

/** Resolve a bundle path, or a name substring looked up in the search directories. */
bool resolvePluginArgument(const std::string& query, const std::vector<std::string>& extraPaths, LoadedPlugin& plugin,
                           std::string& error) {
  ScopedStdoutToStderr silence;
  std::error_code ec;
  if (fs::exists(query, ec)) {
    return loadPlugin(query, {}, plugin, error);
  }
  const auto bundles = findBundles(searchPaths(extraPaths));
  const std::string needle = lower(query);
  std::vector<std::string> matches;
  for (const auto& bundle : bundles) {
    const std::string stem = lower(fs::path(bundle).stem().string());
    if (stem.find(needle) != std::string::npos) {
      matches.push_back(bundle);
      continue;
    }
    // Also match against the class name without executing the plugin? Module::create loads it; acceptable for a helper.
    std::string moduleError;
    auto module = hosting::Module::create(bundle, moduleError);
    if (!module) continue;
    for (const auto& info : module->getFactory().classInfos()) {
      if (info.category() == kVstAudioEffectClass && lower(info.name()).find(needle) != std::string::npos) {
        matches.push_back(bundle);
        break;
      }
    }
  }
  if (matches.empty()) {
    error = "no VST3 plugin matching \"" + query + "\" was found";
    return false;
  }
  if (matches.size() > 1) {
    error = "ambiguous plugin name \"" + query + "\":\n";
    for (const auto& match : matches) error += "  " + match + "\n";
    return false;
  }
  return loadPlugin(matches[0], {}, plugin, error);
}

// ---------------------------------------------------------------------------
// scan
// ---------------------------------------------------------------------------

int cmdScan(const std::vector<std::string>& args) {
  std::vector<std::string> paths;
  bool json = false;
  for (size_t i = 0; i < args.size(); ++i) {
    if (args[i] == "--json") json = true;
    else if (args[i] == "--path" && i + 1 < args.size()) paths.push_back(args[++i]);
    else {
      printError("scan: unknown argument " + args[i]);
      return 2;
    }
  }
  const auto bundles = findBundles(searchPaths(paths));

  struct Entry {
    std::string path, name, vendorName, vendorVersion, vendorUrl, vendorEmail;
    struct Class {
      std::string name, category, subCategories, version, cid;
      bool isInstrument = false;
    };
    std::vector<Class> classes;
  };
  std::vector<Entry> entries;
  std::vector<std::pair<std::string, std::string>> errors;

  {
  ScopedStdoutToStderr silence;
  for (const auto& bundle : bundles) {
    std::string moduleError;
    auto module = hosting::Module::create(bundle, moduleError);
    if (!module) {
      errors.emplace_back(bundle, moduleError.empty() ? "not a VST3 module" : moduleError);
      continue;
    }
    const auto factory = module->getFactory();
    auto info = factory.info();
    Entry entry;
    entry.path = bundle;
    entry.name = module->getName();
    entry.vendorName = info.get().vendor ? info.get().vendor : "";
    entry.vendorEmail = info.get().email ? info.get().email : "";
    entry.vendorUrl = info.get().url ? info.get().url : "";
    for (const auto& classInfo : factory.classInfos()) {
      if (classInfo.category() != kVstAudioEffectClass) continue;
      Entry::Class cls;
      cls.name = classInfo.name();
      cls.category = classInfo.category();
      cls.subCategories = classInfo.subCategoriesString();
      cls.version = classInfo.version();
      cls.cid = cidToHex(classInfo.ID().data());
      cls.isInstrument = cls.subCategories.find("Instrument") != std::string::npos;
      entry.classes.push_back(std::move(cls));
    }
    entries.push_back(std::move(entry));
  }
  }

  if (json) {
    std::string out = "{\"plugins\":[";
    for (size_t i = 0; i < entries.size(); ++i) {
      const auto& entry = entries[i];
      if (i) out += ",";
      out += "{\"path\":" + jsonString(entry.path) + ",\"name\":" + jsonString(entry.name) +
             ",\"vendor\":{\"name\":" + jsonString(entry.vendorName) + ",\"url\":" + jsonString(entry.vendorUrl) +
             ",\"email\":" + jsonString(entry.vendorEmail) + "},\"classes\":[";
      for (size_t c = 0; c < entry.classes.size(); ++c) {
        const auto& cls = entry.classes[c];
        if (c) out += ",";
        out += "{\"name\":" + jsonString(cls.name) + ",\"category\":" + jsonString(cls.category) +
               ",\"subCategories\":" + jsonString(cls.subCategories) + ",\"version\":" + jsonString(cls.version) +
               ",\"cid\":" + jsonString(cls.cid) + ",\"isInstrument\":" + (cls.isInstrument ? "true" : "false") + "}";
      }
      out += "]}";
    }
    out += "],\"errors\":[";
    for (size_t i = 0; i < errors.size(); ++i) {
      if (i) out += ",";
      out += "{\"path\":" + jsonString(errors[i].first) + ",\"error\":" + jsonString(errors[i].second) + "}";
    }
    out += "]}\n";
    std::cout << out;
  } else {
    for (const auto& entry : entries) {
      std::cout << entry.path << "\n  " << entry.name << (entry.vendorName.empty() ? "" : "  (" + entry.vendorName + ")") << "\n";
      for (const auto& cls : entry.classes) {
        std::cout << "    " << (cls.isInstrument ? "[instrument] " : "[audio]      ") << cls.name;
        if (!cls.subCategories.empty()) std::cout << "  " << cls.subCategories;
        if (!cls.version.empty()) std::cout << "  v" << cls.version;
        std::cout << "\n";
      }
    }
    if (entries.empty()) std::cout << "No VST3 plugins found in:\n";
    for (const auto& directory : searchPaths(paths)) std::cout << "  " << directory << "\n";
    for (const auto& problem : errors) std::cout << "! " << problem.first << ": " << problem.second << "\n";
    std::cout << entries.size() << " plugin bundle(s)\n";
  }
  return 0;
}

// ---------------------------------------------------------------------------
// inspect
// ---------------------------------------------------------------------------

int cmdInspect(const std::vector<std::string>& args) {
  if (args.empty()) {
    printError("inspect: expected <bundle.vst3 | name>");
    return 2;
  }
  std::string query = args[0];
  std::string classFilter;
  std::vector<std::string> paths;
  bool json = false;
  for (size_t i = 1; i < args.size(); ++i) {
    if (args[i] == "--json") json = true;
    else if (args[i] == "--path" && i + 1 < args.size()) paths.push_back(args[++i]);
    else if (args[i] == "--class" && i + 1 < args.size()) classFilter = args[++i];
    else {
      printError("inspect: unknown argument " + args[i]);
      return 2;
    }
  }
  ScopedStdoutToStderr silence;
  LoadedPlugin plugin;
  std::string error;
  if (!resolvePluginArgument(query, paths, plugin, error)) {
    printError("inspect: " + error);
    return 1;
  }
  if (!classFilter.empty()) {
    const std::string bundle = plugin.bundlePath;
    plugin = LoadedPlugin{};
    if (!loadPlugin(bundle, classFilter, plugin, error)) {
      printError("inspect: " + error);
      return 1;
    }
  }
  const std::string bundle = plugin.bundlePath;
  std::vector<ParameterInfo> params;
  std::vector<ParamValue> values;
  if (plugin.controller) {
    const int32 count = plugin.controller->getParameterCount();
    for (int32 i = 0; i < count; ++i) {
      ParameterInfo info {};
      if (plugin.controller->getParameterInfo(i, info) != kResultOk) continue;
      params.push_back(info);
      values.push_back(plugin.controller->getParamNormalized(info.id));
    }
  }
  const int32 audioOutputs = plugin.component->getBusCount(kAudio, kOutput);
  const int32 eventInputs = plugin.component->getBusCount(kEvent, kInput);
  int32 outputChannels = 0;
  if (audioOutputs > 0) {
    BusInfo bus {};
    if (plugin.component->getBusInfo(kAudio, kOutput, 0, bus) == kResultOk) outputChannels = bus.channelCount;
  }
  // Destroy the plugin instance (its destructor may print) while stdout is still silenced,
  // then hand stdout back for our JSON / text output.
  const std::string bundleOut = plugin.bundlePath;
  const std::string cidOut = cidToHex(plugin.classInfo->ID().data());
  const std::string classNameOut = plugin.classInfo->name();
  const std::string classVersionOut = plugin.classInfo->version();
  const std::string classSubCategoriesOut = plugin.classInfo->subCategoriesString();
  const std::string vendorOut = plugin.module && plugin.module->getFactory().info().get().vendor ? plugin.module->getFactory().info().get().vendor : "";
  plugin = LoadedPlugin{};
  silence.reset();
  const auto& clsName = classNameOut;

  if (json) {
    std::string out = "{\"path\":" + jsonString(bundle) + ",\"name\":" + jsonString(clsName) +
                      ",\"vendor\":" + jsonString(vendorOut) +
                      ",\"version\":" + jsonString(classVersionOut) + ",\"subCategories\":" + jsonString(classSubCategoriesOut) +
                      ",\"cid\":" + jsonString(cidOut) + ",\"audioOutputChannels\":" + std::to_string(outputChannels) +
                      ",\"eventInputs\":" + std::to_string(eventInputs) + ",\"parameters\":[";
    for (size_t i = 0; i < params.size(); ++i) {
      const auto& p = params[i];
      if (i) out += ",";
      out += "{\"index\":" + std::to_string(i) + ",\"id\":" + std::to_string(p.id) + ",\"title\":" + jsonString(utf16ToUtf8(p.title)) +
             ",\"shortTitle\":" + jsonString(utf16ToUtf8(p.shortTitle)) + ",\"units\":" + jsonString(utf16ToUtf8(p.units)) +
             ",\"stepCount\":" + std::to_string(p.stepCount) + ",\"defaultNormalized\":" + instrum::json::number(p.defaultNormalizedValue) +
             ",\"normalized\":" + instrum::json::number(values[i]) + ",\"flags\":" + std::to_string(p.flags) + "}";
    }
    out += "]}\n";
    std::cout << out;
  } else {
    std::cout << clsName << "  (" << bundle << ")\n";
    std::cout << "  sub-categories: " << classSubCategoriesOut << "\n";
    std::cout << "  version: " << classVersionOut << "   cid: " << cidOut << "\n";
    std::cout << "  audio outputs: " << audioOutputs << " (" << outputChannels << " ch)   event inputs: " << eventInputs << "\n";
    std::cout << "  " << params.size() << " parameter(s):\n";
    for (size_t i = 0; i < params.size(); ++i) {
      const auto& p = params[i];
      std::cout << "    [" << p.id << "] " << utf16ToUtf8(p.title);
      if (const auto units = utf16ToUtf8(p.units); !units.empty()) std::cout << " (" << units << ")";
      std::cout << "  default=" << instrum::json::number(p.defaultNormalizedValue) << " steps=" << p.stepCount
                << " flags=" << p.flags << "\n";
    }
  }
  return 0;
}

// ---------------------------------------------------------------------------
// render
// ---------------------------------------------------------------------------

struct HostEvent {
  enum Kind { NoteOn, NoteOff, Param } kind = NoteOn;
  int64_t frame = 0;
  int16 channel = 0;
  int16 note = 60;
  float velocity = 100.0f;
  int32 paramId = 0;
  double paramValue = 0.0;
};

bool parseEventsFile(const std::string& text, double sampleRate, std::vector<HostEvent>& events, std::vector<std::pair<int32, double>>& initialParams,
                     std::string& error) {
  instrum::json::Value root;
  if (!instrum::json::parse(text, root, error)) {
    error = "events file: " + error;
    return false;
  }
  if (!root.isObject()) {
    error = "events file: expected a JSON object with \"events\" or \"notes\"";
    return false;
  }
  if (const auto* list = root.get("notes"); list && list->isArray()) {
    for (const auto& item : list->array) {
      if (!item.isObject()) continue;
      const double time = item.num("time", 0.0);
      const double duration = item.num("duration", 0.5);
      const int note = static_cast<int>(std::lround(item.num("note", 60.0)));
      double velocity = item.num("velocity", 100.0);
      if (velocity <= 1.0) velocity *= 127.0; // 0..1 float velocities are accepted too
      const int channel = static_cast<int>(std::lround(item.num("channel", 0.0)));
      const int64_t startFrame = static_cast<int64_t>(std::llround(time * sampleRate));
      const int64_t endFrame = startFrame + static_cast<int64_t>(std::llround(std::max(0.0, duration) * sampleRate));
      HostEvent on;
      on.kind = HostEvent::NoteOn;
      on.frame = startFrame;
      on.channel = static_cast<int16>(channel);
      on.note = static_cast<int16>(note);
      on.velocity = static_cast<float>(std::clamp(velocity, 0.0, 127.0));
      events.push_back(on);
      HostEvent off = on;
      off.kind = HostEvent::NoteOff;
      off.frame = endFrame;
      events.push_back(off);
    }
  }
  if (const auto* list = root.get("events"); list && list->isArray()) {
    for (const auto& item : list->array) {
      if (!item.isObject()) continue;
      const std::string type = lower(item.str("type", ""));
      HostEvent event;
      event.frame = static_cast<int64_t>(std::llround(item.num("frame", 0.0)));
      event.channel = static_cast<int16>(std::lround(item.num("channel", 0.0)));
      event.note = static_cast<int16>(std::lround(item.num("note", 60.0)));
      if (type == "noteon") {
        event.kind = HostEvent::NoteOn;
        event.velocity = static_cast<float>(std::clamp(item.num("velocity", 100.0), 0.0, 127.0));
        events.push_back(event);
      } else if (type == "noteoff") {
        event.kind = HostEvent::NoteOff;
        event.velocity = static_cast<float>(item.num("velocity", 64.0));
        events.push_back(event);
      } else if (type == "param") {
        event.kind = HostEvent::Param;
        event.paramId = static_cast<int32>(std::lround(item.num("id", 0.0)));
        event.paramValue = std::clamp(item.num("value", 0.0), 0.0, 1.0);
        if (event.frame <= 0) initialParams.emplace_back(event.paramId, event.paramValue);
        else events.push_back(event);
      }
    }
  }
  std::stable_sort(events.begin(), events.end(), [](const HostEvent& a, const HostEvent& b) { return a.frame < b.frame; });
  return true;
}

int cmdRender(const std::vector<std::string>& args) {
  if (args.empty()) {
    printError("render: expected <bundle.vst3 | name> --events <file> --out <file.wav>");
    return 2;
  }
  std::string query = args[0];
  std::string eventsPath;
  std::string outPath;
  std::string classFilter;
  std::string statePath;
  std::vector<std::string> paths;
  std::vector<std::pair<int32, double>> cliParams;
  double sampleRateValue = 48000.0;
  int blockSize = 256;
  double secondsOverride = -1.0;
  bool json = false;

  for (size_t i = 1; i < args.size(); ++i) {
    const std::string& arg = args[i];
    if (arg == "--events" && i + 1 < args.size()) eventsPath = args[++i];
    else if (arg == "--out" && i + 1 < args.size()) outPath = args[++i];
    else if (arg == "--class" && i + 1 < args.size()) classFilter = args[++i];
    else if (arg == "--state" && i + 1 < args.size()) statePath = args[++i];
    else if (arg == "--path" && i + 1 < args.size()) paths.push_back(args[++i]);
    else if (arg == "--sample-rate" && i + 1 < args.size()) sampleRateValue = std::atof(args[++i].c_str());
    else if (arg == "--block" && i + 1 < args.size()) blockSize = std::max(16, std::atoi(args[++i].c_str()));
    else if (arg == "--seconds" && i + 1 < args.size()) secondsOverride = std::atof(args[++i].c_str());
    else if (arg == "--param" && i + 1 < args.size()) {
      const std::string pair = args[++i];
      const auto eq = pair.find('=');
      if (eq == std::string::npos) {
        printError("render: --param expects <id>=<normalized 0..1>");
        return 2;
      }
      cliParams.emplace_back(std::atoi(pair.substr(0, eq).c_str()), std::clamp(std::atof(pair.substr(eq + 1).c_str()), 0.0, 1.0));
    } else if (arg == "--json") json = true;
    else {
      printError("render: unknown argument " + arg);
      return 2;
    }
  }
  if (eventsPath.empty() || outPath.empty()) {
    printError("render: --events <file> and --out <file.wav> are required");
    return 2;
  }
  if (!(sampleRateValue >= 8000.0 && sampleRateValue <= 192000.0)) {
    printError("render: --sample-rate must be between 8000 and 192000");
    return 2;
  }
  const int sampleRate = static_cast<int>(std::lround(sampleRateValue));

  std::string text, error;
  if (!readFile(eventsPath, text, error)) {
    printError("render: " + error);
    return 1;
  }
  std::vector<HostEvent> events;
  std::vector<std::pair<int32, double>> initialParams;
  if (!parseEventsFile(text, sampleRate, events, initialParams, error)) {
    printError("render: " + error);
    return 1;
  }

  ScopedStdoutToStderr silence;
  LoadedPlugin plugin;
  if (!resolvePluginArgument(query, paths, plugin, error)) {
    printError("render: " + error);
    return 1;
  }
  if (!classFilter.empty() && lower(plugin.classInfo->name()).find(lower(classFilter)) == std::string::npos) {
    const std::string bundle = plugin.bundlePath;
    plugin = LoadedPlugin{};
    if (!loadPlugin(bundle, classFilter, plugin, error)) {
      printError("render: " + error);
      return 1;
    }
  }

  // Optional raw component state (saved plugin state, e.g. a sampler's loaded
  // instrument). Loaded before activation, as hosts do when restoring a project.
  if (!statePath.empty()) {
    std::ifstream stateFile(statePath, std::ios::binary);
    if (!stateFile) {
      plugin = LoadedPlugin{};
      printError("render: could not read state file " + statePath);
      return 1;
    }
    std::vector<char> stateBytes((std::istreambuf_iterator<char>(stateFile)), std::istreambuf_iterator<char>());
    if (stateBytes.empty()) {
      plugin = LoadedPlugin{};
      printError("render: state file is empty: " + statePath);
      return 1;
    }
    Steinberg::MemoryStream stream(stateBytes.data(), static_cast<TSize>(stateBytes.size()));
    const tresult compStateResult = plugin.component ? plugin.component->setState(&stream) : kNotImplemented;
    stream.seek(0, IBStream::kIBSeekSet, nullptr);
    const tresult ctrlStateResult = plugin.controller ? plugin.controller->setComponentState(&stream) : kNotImplemented;
    if (compStateResult != kResultOk && ctrlStateResult != kResultOk) {
      plugin = LoadedPlugin{};
      printError("render: plugin rejected the state in " + statePath);
      return 1;
    }
  }

  ProcessSetup setup {};
  setup.processMode = kOffline;
  setup.symbolicSampleSize = kSample32;
  setup.maxSamplesPerBlock = blockSize;
  setup.sampleRate = sampleRate;
  if (plugin.processor->setupProcessing(setup) != kResultOk) {
    printError("render: plugin rejected the processing setup");
    return 1;
  }
  for (const auto& [id, value] : cliParams) initialParams.emplace_back(id, value);
  for (const auto& [id, value] : initialParams) {
    if (plugin.controller) plugin.controller->setParamNormalized(static_cast<ParamID>(id), value);
  }

  const int32 outputBuses = plugin.component->getBusCount(kAudio, kOutput);
  if (outputBuses <= 0) {
    printError("render: plugin has no audio output bus");
    return 1;
  }
  // Tell the plugin which buses the host will actually feed. JUCE-based plugins
  // (Dexed, TAL, most commercial VST3s) ignore audio written to output buses that
  // were never activated via IComponent::activateBus — they default to inactive
  // and copy silence back to the host. We feed events and collect audio outputs,
  // but supply no input audio buffers, so audio inputs stay deactivated.
  for (int32 i = 0; i < outputBuses; ++i) {
    plugin.component->activateBus(kAudio, kOutput, i, true);
  }
  const int32 inputBuses = plugin.component->getBusCount(kAudio, kInput);
  for (int32 i = 0; i < inputBuses; ++i) {
    plugin.component->activateBus(kAudio, kInput, i, false);
  }
  const int32 eventInputBuses = plugin.component->getBusCount(kEvent, kInput);
  for (int32 i = 0; i < eventInputBuses; ++i) {
    plugin.component->activateBus(kEvent, kInput, i, true);
  }
  const int32 eventOutputBuses = plugin.component->getBusCount(kEvent, kOutput);
  for (int32 i = 0; i < eventOutputBuses; ++i) {
    plugin.component->activateBus(kEvent, kOutput, i, false);
  }
  BusInfo busInfo {};
  plugin.component->getBusInfo(kAudio, kOutput, 0, busInfo);
  const int channels = std::clamp(static_cast<int>(busInfo.channelCount), 1, 8);

  if (plugin.component->setActive(true) != kResultOk) {
    printError("render: plugin failed to activate");
    return 1;
  }
  plugin.processor->setProcessing(true);

  // Total length: last event + plugin tail + small margin, or --seconds.
  int64_t lastEventFrame = 0;
  for (const auto& event : events) lastEventFrame = std::max(lastEventFrame, event.frame);
  const double tailSeconds = std::min(30.0, static_cast<double>(plugin.processor->getTailSamples()) / sampleRate);
  int64_t totalFrames = secondsOverride > 0.0
                            ? static_cast<int64_t>(std::llround(secondsOverride * sampleRate))
                            : lastEventFrame + static_cast<int64_t>(std::llround((tailSeconds + 0.25) * sampleRate));

  std::vector<std::vector<float>> output(static_cast<size_t>(channels), std::vector<float>(static_cast<size_t>(totalFrames), 0.0f));
  std::vector<float*> pointers(static_cast<size_t>(channels), nullptr);
  size_t eventCursor = 0;

  for (int64_t blockStart = 0; blockStart < totalFrames; blockStart += blockSize) {
    const int32 frames = static_cast<int32>(std::min<int64_t>(blockSize, totalFrames - blockStart));
    EventList blockEvents(256);
    ParameterChanges blockParams(64);
    if (blockStart == 0) {
      // Deliver startup parameters through the process call as well. Split-component
      // plugins (most JUCE VST3s) only apply parameters arriving in ProcessData;
      // controller->setParamNormalized alone never reaches their DSP.
      for (const auto& [id, value] : initialParams) {
        int32 queueIndex = 0;
        if (IParamValueQueue* queue = blockParams.addParameterData(static_cast<ParamID>(id), queueIndex)) {
          queue->addPoint(0, value, queueIndex);
        }
      }
    }
    while (eventCursor < events.size() && events[eventCursor].frame < blockStart + frames) {
      const HostEvent& source = events[eventCursor++];
      if (source.frame < blockStart) continue;
      const int32 offset = static_cast<int32>(source.frame - blockStart);
      if (source.kind == HostEvent::Param) {
        int32 queueIndex = 0;
        if (IParamValueQueue* queue = blockParams.addParameterData(static_cast<ParamID>(source.paramId), queueIndex)) {
          queue->addPoint(offset, source.paramValue, queueIndex);
        }
        continue;
      }
      Event event {};
      event.busIndex = 0;
      event.sampleOffset = offset;
      if (source.kind == HostEvent::NoteOn) {
        event.type = Event::kNoteOnEvent;
        event.noteOn.channel = source.channel;
        event.noteOn.pitch = source.note;
        event.noteOn.velocity = source.velocity / 127.0f;
        event.noteOn.length = 0;
        event.noteOn.noteId = -1;
        event.noteOn.tuning = 0.0f;
      } else {
        event.type = Event::kNoteOffEvent;
        event.noteOff.channel = source.channel;
        event.noteOff.pitch = source.note;
        event.noteOff.velocity = source.velocity / 127.0f;
        event.noteOff.noteId = -1;
        event.noteOff.tuning = 0.0f;
      }
      blockEvents.addEvent(event);
    }

    for (int ch = 0; ch < channels; ++ch) {
      pointers[static_cast<size_t>(ch)] = output[static_cast<size_t>(ch)].data() + blockStart;
    }
    AudioBusBuffers outputBus {};
    outputBus.numChannels = channels;
    outputBus.channelBuffers32 = pointers.data();
    outputBus.silenceFlags = 0;

    ParameterChanges outputParams(64);
    ProcessData data {};
    data.processMode = kOffline;
    data.symbolicSampleSize = kSample32;
    data.numSamples = frames;
    data.numInputs = 0;
    data.inputs = nullptr;
    data.numOutputs = 1;
    data.outputs = &outputBus;
    // Always hand over (possibly empty) event and parameter-change lists, the way
    // DAWs do. Some plugins (e.g. sfizz 1.2.x) skip ALL MIDI whenever either
    // inputParameterChanges or inputEvents is null, even if only notes are sent.
    data.inputEvents = &blockEvents;
    data.inputParameterChanges = &blockParams;
    data.outputParameterChanges = &outputParams;
    data.processContext = nullptr;

    const tresult result = plugin.processor->process(data);
    if (result != kResultOk) {
      plugin.processor->setProcessing(false);
      plugin.component->setActive(false);
      printError("render: plugin process() returned 0x" + std::to_string(result));
      return 1;
    }
  }

  plugin.processor->setProcessing(false);
  plugin.component->setActive(false);
  const std::string classNameRender = plugin.classInfo->name();
  const std::string bundleRender = plugin.bundlePath;
  plugin = LoadedPlugin{}; // destroy the plugin while stdout is still silenced
  silence.reset();

  double peak = 0.0;
  double sumSquares = 0.0;
  uint64_t sampleCount = 0;
  bool finite = true;
  for (const auto& channel : output) {
    for (const float sample : channel) {
      if (!std::isfinite(sample)) finite = false;
      if (!std::isfinite(sample)) continue;
      const double magnitude = std::fabs(static_cast<double>(sample));
      if (magnitude > peak) peak = magnitude;
      sumSquares += magnitude * magnitude;
      ++sampleCount;
    }
  }
  const double rms = sampleCount > 0 ? std::sqrt(sumSquares / static_cast<double>(sampleCount)) : 0.0;

  if (!instrum::writeFloatWav(outPath, output, sampleRate, error)) {
    printError("render: " + error);
    return 1;
  }

  const std::string& className = classNameRender;
  if (json) {
    std::string out = "{\"ok\":true,\"plugin\":" + jsonString(className) + ",\"bundle\":" + jsonString(bundleRender) +
                      ",\"output\":" + jsonString(outPath) + ",\"sampleRate\":" + std::to_string(sampleRate) +
                      ",\"channels\":" + std::to_string(channels) + ",\"frames\":" + std::to_string(totalFrames) +
                      ",\"seconds\":" + instrum::json::number(static_cast<double>(totalFrames) / sampleRate) +
                      ",\"tailSeconds\":" + instrum::json::number(tailSeconds) + ",\"peak\":" + instrum::json::number(peak) +
                      ",\"rms\":" + instrum::json::number(rms) + ",\"finite\":" + (finite ? "true" : "false") +
                      ",\"events\":" + std::to_string(events.size()) + ",\"params\":" + std::to_string(cliParams.size() + initialParams.size()) + "}\n";
    std::cout << out;
  } else {
    std::cout << "Rendered " << className << " -> " << outPath << "\n  " << (static_cast<double>(totalFrames) / sampleRate)
              << " s, " << channels << " ch @ " << sampleRate << " Hz, peak " << peak << ", rms " << rms << ", "
              << (finite ? "finite" : "NON-FINITE SAMPLES") << "\n";
  }
  return finite ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

void printUsage() {
  std::cout << "instrum-host " << INSTRUM_HOST_VERSION << " — headless VST3 host helper for Instrum\n\n"
            << "Usage:\n"
            << "  instrum-host scan [--path <dir>]... [--json]\n"
            << "  instrum-host inspect <bundle.vst3 | name> [--class <substr>] [--path <dir>]... [--json]\n"
            << "  instrum-host render <bundle.vst3 | name> --events <events.json> --out <out.wav>\n"
            << "                      [--sample-rate 48000] [--block 256] [--seconds <n>] [--param <id>=<0..1>]...\n"
            << "                      [--class <substr>] [--path <dir>]... [--json]\n\n"
            << "Search folders: $INSTRUM_VST3_PATH, ~/Library/Audio/Plug-Ins/VST3, /Library/Audio/Plug-Ins/VST3.\n\n"
            << "Events file: { \"notes\": [{ \"time\": 0, \"duration\": 0.5, \"note\": 60, \"velocity\": 100 }] }\n"
            << "or raw { \"events\": [{ \"frame\": 0, \"type\": \"noteOn\", \"note\": 60, \"velocity\": 100, \"channel\": 0 },\n"
            << "                         { \"type\": \"noteOff\" | \"param\", ... }] }.\n";
}

} // namespace

int main(int argc, char** argv) {
  std::vector<std::string> args(argv + 1, argv + argc);
  if (args.empty() || args[0] == "--help" || args[0] == "-h" || args[0] == "help") {
    printUsage();
    return args.empty() ? 2 : 0;
  }
  if (args[0] == "--version" || args[0] == "-V") {
    std::cout << INSTRUM_HOST_VERSION << "\n";
    return 0;
  }
  const std::string command = args[0];
  const std::vector<std::string> rest(args.begin() + 1, args.end());
  try {
    if (command == "scan") return cmdScan(rest);
    if (command == "inspect") return cmdInspect(rest);
    if (command == "render") return cmdRender(rest);
  } catch (const std::exception& exception) {
    printError(std::string("unexpected error: ") + exception.what());
    return 1;
  }
  printError("unknown command \"" + command + "\" (try --help)");
  return 2;
}
