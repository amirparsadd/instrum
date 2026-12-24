#include "json.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace instrum {
namespace json {

const Value* Value::get(const std::string& key) const {
  if (type != Object) return nullptr;
  for (const auto& entry : object) {
    if (entry.first == key) return &entry.second;
  }
  return nullptr;
}

double Value::num(const std::string& key, double fallback) const {
  const Value* value = get(key);
  return value && value->isNumber() ? value->number : fallback;
}

std::string Value::str(const std::string& key, const std::string& fallback) const {
  const Value* value = get(key);
  return value && value->isString() ? value->string : fallback;
}

namespace {

class Parser {
public:
  explicit Parser(const std::string& text) : text_(text) {}

  bool run(Value& out, std::string& error) {
    skipSpace();
    if (!parseValue(out)) {
      error = error_.empty() ? "invalid JSON" : error_;
      return false;
    }
    skipSpace();
    if (pos_ != text_.size()) {
      error = "unexpected trailing characters after JSON value";
      return false;
    }
    return true;
  }

private:
  const std::string& text_;
  size_t pos_ = 0;
  std::string error_;

  void skipSpace() {
    while (pos_ < text_.size()) {
      const char c = text_[pos_];
      if (c == ' ' || c == '\t' || c == '\n' || c == '\r') ++pos_;
      else break;
    }
  }
  bool fail(const char* message) {
    if (error_.empty()) error_ = std::string(message) + " at byte " + std::to_string(pos_);
    return false;
  }
  bool literal(const char* word) {
    const size_t length = std::string(word).size();
    if (text_.compare(pos_, length, word) != 0) return false;
    pos_ += length;
    return true;
  }
  bool parseValue(Value& out) {
    skipSpace();
    if (pos_ >= text_.size()) return fail("unexpected end of JSON");
    const char c = text_[pos_];
    if (c == '{') return parseObject(out);
    if (c == '[') return parseArray(out);
    if (c == '"') {
      out = Value{};
      out.type = Value::String;
      return parseString(out.string);
    }
    if (c == 't' && literal("true")) {
      out = Value{};
      out.type = Value::Bool;
      out.boolean = true;
      return true;
    }
    if (c == 'f' && literal("false")) {
      out = Value{};
      out.type = Value::Bool;
      out.boolean = false;
      return true;
    }
    if (c == 'n' && literal("null")) {
      out = Value{};
      return true;
    }
    return parseNumber(out);
  }
  bool parseNumber(Value& out) {
    const char* start = text_.c_str() + pos_;
    char* end = nullptr;
    const double number = std::strtod(start, &end);
    if (end == start) return fail("invalid number");
    pos_ += static_cast<size_t>(end - start);
    out = Value{};
    out.type = Value::Number;
    out.number = number;
    return true;
  }
  bool parseString(std::string& out) {
    if (text_[pos_] != '"') return fail("expected string");
    ++pos_;
    out.clear();
    while (pos_ < text_.size()) {
      const char c = text_[pos_++];
      if (c == '"') return true;
      if (c != '\\') {
        out.push_back(c);
        continue;
      }
      if (pos_ >= text_.size()) return fail("unterminated escape");
      const char esc = text_[pos_++];
      switch (esc) {
        case '"': out.push_back('"'); break;
        case '\\': out.push_back('\\'); break;
        case '/': out.push_back('/'); break;
        case 'b': out.push_back('\b'); break;
        case 'f': out.push_back('\f'); break;
        case 'n': out.push_back('\n'); break;
        case 'r': out.push_back('\r'); break;
        case 't': out.push_back('\t'); break;
        case 'u': {
          if (pos_ + 4 > text_.size()) return fail("bad unicode escape");
          unsigned code = 0;
          for (int i = 0; i < 4; ++i) {
            const char h = text_[pos_++];
            code <<= 4;
            if (h >= '0' && h <= '9') code |= static_cast<unsigned>(h - '0');
            else if (h >= 'a' && h <= 'f') code |= static_cast<unsigned>(h - 'a' + 10);
            else if (h >= 'A' && h <= 'F') code |= static_cast<unsigned>(h - 'A' + 10);
            else return fail("bad unicode escape");
          }
          if (code < 0x80) {
            out.push_back(static_cast<char>(code));
          } else if (code < 0x800) {
            out.push_back(static_cast<char>(0xc0 | (code >> 6)));
            out.push_back(static_cast<char>(0x80 | (code & 0x3f)));
          } else {
            out.push_back(static_cast<char>(0xe0 | (code >> 12)));
            out.push_back(static_cast<char>(0x80 | ((code >> 6) & 0x3f)));
            out.push_back(static_cast<char>(0x80 | (code & 0x3f)));
          }
          break;
        }
        default: return fail("unknown escape");
      }
    }
    return fail("unterminated string");
  }
  bool parseArray(Value& out) {
    ++pos_; // [
    out = Value{};
    out.type = Value::Array;
    skipSpace();
    if (pos_ < text_.size() && text_[pos_] == ']') {
      ++pos_;
      return true;
    }
    for (;;) {
      Value element;
      if (!parseValue(element)) return false;
      out.array.push_back(std::move(element));
      skipSpace();
      if (pos_ >= text_.size()) return fail("unterminated array");
      if (text_[pos_] == ',') {
        ++pos_;
        continue;
      }
      if (text_[pos_] == ']') {
        ++pos_;
        return true;
      }
      return fail("expected ',' or ']' in array");
    }
  }
  bool parseObject(Value& out) {
    ++pos_; // {
    out = Value{};
    out.type = Value::Object;
    skipSpace();
    if (pos_ < text_.size() && text_[pos_] == '}') {
      ++pos_;
      return true;
    }
    for (;;) {
      skipSpace();
      if (pos_ >= text_.size() || text_[pos_] != '"') return fail("expected object key");
      std::string key;
      if (!parseString(key)) return false;
      skipSpace();
      if (pos_ >= text_.size() || text_[pos_] != ':') return fail("expected ':' after object key");
      ++pos_;
      Value value;
      if (!parseValue(value)) return false;
      out.object.emplace_back(std::move(key), std::move(value));
      skipSpace();
      if (pos_ >= text_.size()) return fail("unterminated object");
      if (text_[pos_] == ',') {
        ++pos_;
        continue;
      }
      if (text_[pos_] == '}') {
        ++pos_;
        return true;
      }
      return fail("expected ',' or '}' in object");
    }
  }
};

} // namespace

bool parse(const std::string& text, Value& out, std::string& error) {
  Parser parser(text);
  return parser.run(out, error);
}

std::string escape(const std::string& text) {
  std::string out;
  out.reserve(text.size() + 8);
  for (const unsigned char c : text) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buffer[8];
          std::snprintf(buffer, sizeof(buffer), "\\u%04x", c);
          out += buffer;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  return out;
}

std::string number(double value) {
  if (!std::isfinite(value)) return "null";
  char buffer[40];
  std::snprintf(buffer, sizeof(buffer), "%.9g", value);
  return buffer;
}

} // namespace json
} // namespace instrum
