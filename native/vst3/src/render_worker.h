// Renders notes off the audio thread.
//
// Two modes:
//  - submit()/collect(): realtime hosts. The audio thread queues render jobs
//    and picks up finished buffers on later process calls. JavaScript (and
//    even a JIT-less JavaScriptCore) never runs on the audio thread.
//  - renderSync(): offline/prefetch rendering. Blocks until the worker is done
//    so bounces are sample-accurate and deterministic.
#pragma once

#include <condition_variable>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace instrum {

/** Interleaved stereo float samples (L,R,L,R,...). */
struct AudioBuffer {
  std::vector<float> data;
  int64_t frames() const { return static_cast<int64_t>(data.size() / 2); }
};

struct RenderRequest {
  int note = 60;
  float velocity = 0.8f;
  double gate = 0.5;
  std::string articulation;
  std::string paramsJson;
  uint32_t seed = 1;
  int sampleRate = 48000;
};

struct RenderOutcome {
  bool ok = false;
  std::shared_ptr<const AudioBuffer> buffer;
  std::string error;
};

struct AsyncRenderResult {
  uint64_t jobId = 0;
  RenderOutcome outcome;
};

class RenderWorker {
public:
  explicit RenderWorker(std::string script);
  ~RenderWorker();
  RenderWorker(const RenderWorker&) = delete;
  RenderWorker& operator=(const RenderWorker&) = delete;

  /** Start the worker thread and compile the bundle; returns once loading finished. Inspect loaded()/loadError(). */
  void start();
  void stop();

  bool loaded() const;
  std::string loadError() const;

  /** Queue a realtime render job. Results come back through collect(). */
  void submit(uint64_t jobId, RenderRequest request);

  /** Move finished realtime jobs into `out` (never blocks on rendering). */
  void collect(std::vector<AsyncRenderResult>& out);

  /** Render synchronously (offline mode). Must not be mixed with submit() from another thread at the same time. */
  RenderOutcome renderSync(const RenderRequest& request);

  /** Number of queued + running jobs (diagnostics/tests). */
  size_t pendingJobs() const;

private:
  struct Job {
    uint64_t jobId = 0;
    bool sync = false;
    RenderRequest request;
  };

  void threadMain();
  RenderOutcome execute(const RenderRequest& request);

  std::string script_;
  mutable std::mutex mutex_;
  std::condition_variable cv_;
  std::condition_variable syncCv_;
  std::deque<Job> jobs_;
  std::deque<AsyncRenderResult> done_;
  std::thread thread_;
  bool started_ = false;
  bool stop_ = false;
  bool loaded_ = false;
  bool loadFinished_ = false;
  bool syncDone_ = false;
  std::string loadError_;
  RenderOutcome syncOutcome_;
  std::unique_ptr<class JsContext> js_; // owned by the worker thread
};

} // namespace instrum
