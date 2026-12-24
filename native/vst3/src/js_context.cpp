#include "js_context.h"

#include <JavaScriptCore/JSContextRef.h>
#include <JavaScriptCore/JSObjectRef.h>
#include <JavaScriptCore/JSStringRef.h>
#include <JavaScriptCore/JSTypedArray.h>
#include <JavaScriptCore/JSValueRef.h>

#include <cstring>

namespace instrum {

namespace {

std::string toStdString(JSContextRef ctx, JSStringRef str) {
  if (!str) return {};
  const size_t maxSize = JSStringGetMaximumUTF8CStringSize(str);
  if (maxSize == 0) return {};
  std::string buffer(maxSize, '\0');
  const size_t written = JSStringGetUTF8CString(str, buffer.data(), maxSize);
  if (written > 0) buffer.resize(written - 1); // written includes the terminating NUL
  else buffer.clear();
  return buffer;
}

std::string valueToStdString(JSContextRef ctx, JSValueRef value) {
  JSStringRef str = JSValueToStringCopy(ctx, value, nullptr);
  if (!str) return "unknown value";
  std::string out = toStdString(ctx, str);
  JSStringRelease(str);
  return out;
}

std::string exceptionToStdString(JSContextRef ctx, JSValueRef exception) {
  if (!exception) return "unknown JavaScript exception";
  if (!JSValueIsObject(ctx, exception)) return valueToStdString(ctx, exception);
  JSObjectRef obj = JSValueToObject(ctx, exception, nullptr);
  JSStringRef nameKey = JSStringCreateWithUTF8CString("name");
  JSStringRef messageKey = JSStringCreateWithUTF8CString("message");
  JSValueRef nameValue = JSObjectGetProperty(ctx, obj, nameKey, nullptr);
  JSValueRef messageValue = JSObjectGetProperty(ctx, obj, messageKey, nullptr);
  JSStringRelease(nameKey);
  JSStringRelease(messageKey);
  std::string message;
  if (messageValue && JSValueIsString(ctx, messageValue)) message = valueToStdString(ctx, messageValue);
  if (message.empty()) return valueToStdString(ctx, exception);
  if (nameValue && JSValueIsString(ctx, nameValue)) {
    std::string name = valueToStdString(ctx, nameValue);
    if (!name.empty() && name != "Error") return name + ": " + message;
  }
  return message;
}

} // namespace

JsContext::JsContext() = default;

JsContext::~JsContext() { reset(); }

void JsContext::reset() {
  if (ctx_) {
    JSGlobalContextRelease(static_cast<JSGlobalContextRef>(ctx_));
    ctx_ = nullptr;
    renderFn_ = nullptr;
  }
}

bool JsContext::load(const std::string& script, std::string& error) {
  reset();
  JSGlobalContextRef ctx = JSGlobalContextCreate(nullptr);
  if (!ctx) {
    error = "could not create a JavaScriptCore context";
    return false;
  }

  JSStringRef source = JSStringCreateWithUTF8CString(script.c_str());
  JSValueRef exception = nullptr;
  JSEvaluateScript(ctx, source, nullptr, nullptr, 1, &exception);
  JSStringRelease(source);
  if (exception) {
    error = "engine bundle failed to evaluate: " + exceptionToStdString(ctx, exception);
    JSGlobalContextRelease(ctx);
    return false;
  }

  JSStringRef apiName = JSStringCreateWithUTF8CString("__instrum");
  JSValueRef api = JSObjectGetProperty(ctx, JSContextGetGlobalObject(ctx), apiName, &exception);
  JSStringRelease(apiName);
  if (exception || !api || !JSValueIsObject(ctx, api)) {
    error = "engine bundle did not register globalThis.__instrum";
    JSGlobalContextRelease(ctx);
    return false;
  }

  JSObjectRef apiObject = JSValueToObject(ctx, api, &exception);
  JSStringRef fnName = JSStringCreateWithUTF8CString("renderNote");
  JSValueRef fn = JSObjectGetProperty(ctx, apiObject, fnName, &exception);
  JSStringRelease(fnName);
  if (exception || !fn || !JSValueIsObject(ctx, fn)) {
    error = "engine bundle does not expose __instrum.renderNote";
    JSGlobalContextRelease(ctx);
    return false;
  }
  JSObjectRef fnObject = JSValueToObject(ctx, fn, &exception);
  if (exception || !fnObject) {
    error = "engine bundle does not expose __instrum.renderNote";
    JSGlobalContextRelease(ctx);
    return false;
  }

  ctx_ = ctx;
  renderFn_ = fnObject;
  return true;
}

bool JsContext::renderNote(const std::string& requestJson, std::vector<float>& interleaved, std::string& error) {
  if (!loaded()) {
    error = "JavaScript engine is not loaded";
    return false;
  }
  auto ctx = static_cast<JSGlobalContextRef>(ctx_);
  JSObjectRef fn = JSValueToObject(ctx, static_cast<JSValueRef>(renderFn_), nullptr);
  if (!fn) {
    error = "JavaScript engine is not loaded";
    return false;
  }

  JSStringRef reqStr = JSStringCreateWithUTF8CString(requestJson.c_str());
  JSValueRef arg = JSValueMakeString(ctx, reqStr);
  JSStringRelease(reqStr);

  JSValueRef exception = nullptr;
  JSValueRef result = JSObjectCallAsFunction(ctx, fn, nullptr, 1, &arg, &exception);
  if (exception) {
    error = exceptionToStdString(ctx, exception);
    return false;
  }
  if (!result || !JSValueIsObject(ctx, result)) {
    error = "renderNote did not return a Float32Array";
    return false;
  }
  const JSTypedArrayType type = JSValueGetTypedArrayType(ctx, result, &exception);
  if (exception || type != kJSTypedArrayTypeFloat32Array) {
    error = "renderNote returned an unexpected type (expected Float32Array)";
    return false;
  }
  JSObjectRef obj = JSValueToObject(ctx, result, &exception);
  if (exception || !obj) {
    error = "renderNote did not return an object";
    return false;
  }
  const size_t byteLength = JSObjectGetTypedArrayByteLength(ctx, obj, &exception);
  if (exception || (byteLength % sizeof(float)) != 0) {
    error = "renderNote returned a malformed Float32Array";
    return false;
  }
  const void* bytes = JSObjectGetTypedArrayBytesPtr(ctx, obj, &exception);
  if (exception || (!bytes && byteLength > 0)) {
    error = "could not read the samples returned by renderNote";
    return false;
  }
  interleaved.resize(byteLength / sizeof(float));
  if (byteLength > 0) std::memcpy(interleaved.data(), bytes, byteLength);
  return true;
}

} // namespace instrum
