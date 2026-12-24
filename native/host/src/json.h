// Tiny JSON reader/writer helpers for instrum-host (no external dependencies).
#pragma once

#include <string>
#include <utility>
#include <vector>

namespace instrum {
namespace json {

struct Value {
  enum Type { Null, Bool, Number, String, Array, Object };
  Type type = Null;
  bool boolean = false;
  double number = 0.0;
  std::string string;
  std::vector<Value> array;
  std::vector<std::pair<std::string, Value>> object;

  bool isNull() const { return type == Null; }
  bool isObject() const { return type == Object; }
  bool isArray() const { return type == Array; }
  bool isString() const { return type == String; }
  bool isNumber() const { return type == Number; }
  bool isBool() const { return type == Bool; }
  const Value* get(const std::string& key) const;
  double num(const std::string& key, double fallback) const;
  std::string str(const std::string& key, const std::string& fallback) const;
};

bool parse(const std::string& text, Value& out, std::string& error);

/** Escape a UTF-8 string for embedding in JSON output (returns the escaped contents without quotes). */
std::string escape(const std::string& text);

/** Render a double compactly for JSON. */
std::string number(double value);

} // namespace json
} // namespace instrum
