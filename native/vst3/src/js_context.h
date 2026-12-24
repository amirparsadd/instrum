// Minimal RAII wrapper around a JavaScriptCore global context (macOS system
// framework). The bridge bundle is evaluated once per plugin activation; the
// worker thread is the only thread that touches this object.
#pragma once

#include <string>
#include <vector>

namespace instrum {

class JsContext {
public:
  JsContext();
  ~JsContext();
  JsContext(const JsContext&) = delete;
  JsContext& operator=(const JsContext&) = delete;

  /** Evaluate `script` and resolve globalThis.__instrum.renderNote. */
  bool load(const std::string& script, std::string& error);

  /**
   * Call __instrum.renderNote(requestJson). On success `interleaved` receives
   * the returned Float32Array (L,R,L,R,...). Returns false and fills `error` on
   * a JavaScript exception or an unexpected return value.
   */
  bool renderNote(const std::string& requestJson, std::vector<float>& interleaved, std::string& error);

  bool loaded() const { return ctx_ != nullptr && renderFn_ != nullptr; }

private:
  void reset();
  std::string describeValue(void* jsValue); // JSValueRef → human-readable text

  void* ctx_ = nullptr;       // JSGlobalContextRef
  void* renderFn_ = nullptr;  // JSObjectRef
};

} // namespace instrum
