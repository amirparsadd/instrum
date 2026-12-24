#include "render_worker.h"
#include "js_context.h"

#include <cstdio>
#include <utility>

namespace instrum {

RenderWorker::RenderWorker(std::string script) : script_(std::move(script)) {}

RenderWorker::~RenderWorker() { stop(); }

void RenderWorker::start() {
  if (started_) return;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    stop_ = false;
    loaded_ = false;
    loadFinished_ = false;
    loadError_.clear();
    started_ = true;
  }
  thread_ = std::thread([this] { threadMain(); });
  // Loading the bundle takes a few milliseconds; wait so the first process() call sees a ready engine.
  std::unique_lock<std::mutex> lock(mutex_);
  cv_.wait(lock, [this] { return loadFinished_ || stop_; });
}

void RenderWorker::stop() {
  if (!started_) return;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    stop_ = true;
  }
  cv_.notify_all();
  if (thread_.joinable()) thread_.join();
  started_ = false;
  loaded_ = false;
}

bool RenderWorker::loaded() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return loaded_;
}

std::string RenderWorker::loadError() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return loadError_;
}

size_t RenderWorker::pendingJobs() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return jobs_.size();
}

void RenderWorker::submit(uint64_t jobId, RenderRequest request) {
  {
    std::lock_guard<std::mutex> lock(mutex_);
    jobs_.push_back(Job{jobId, false, std::move(request)});
  }
  cv_.notify_one();
}

void RenderWorker::collect(std::vector<AsyncRenderResult>& out) {
  std::lock_guard<std::mutex> lock(mutex_);
  while (!done_.empty()) {
    out.push_back(std::move(done_.front()));
    done_.pop_front();
  }
}

RenderOutcome RenderWorker::renderSync(const RenderRequest& request) {
  {
    std::unique_lock<std::mutex> lock(mutex_);
    if (!started_) {
      RenderOutcome outcome;
      outcome.error = "render worker is not running";
      return outcome;
    }
    syncDone_ = false;
    jobs_.push_back(Job{0, true, request});
    cv_.notify_one();
    syncCv_.wait(lock, [this] { return syncDone_; });
    syncDone_ = false;
    return syncOutcome_;
  }
}

RenderOutcome RenderWorker::execute(const RenderRequest& request) {
  RenderOutcome outcome;
  if (!js_ || !js_->loaded()) {
    outcome.error = "JavaScript engine is not loaded";
    return outcome;
  }
  const std::string json = "{\"note\":" + std::to_string(request.note) + ",\"velocity\":" + std::to_string(request.velocity) +
                           ",\"gate\":" + std::to_string(request.gate) + ",\"articulation\":\"" + request.articulation +
                           "\",\"params\":" + (request.paramsJson.empty() ? "{}" : request.paramsJson) +
                           ",\"sampleRate\":" + std::to_string(request.sampleRate) + ",\"seed\":" + std::to_string(request.seed) + "}";
  auto buffer = std::make_shared<AudioBuffer>();
  if (!js_->renderNote(json, buffer->data, outcome.error)) {
    return outcome;
  }
  outcome.ok = true;
  outcome.buffer = std::move(buffer);
  return outcome;
}

void RenderWorker::threadMain() {
  auto context = std::make_unique<JsContext>();
  std::string error;
  const bool ok = context->load(script_, error);
  {
    std::lock_guard<std::mutex> lock(mutex_);
    loaded_ = ok;
    loadError_ = error;
    loadFinished_ = true;
    js_ = std::move(context);
  }
  cv_.notify_all();
  if (!ok) std::fprintf(stderr, "[Instrum] JavaScript engine failed to load: %s\n", error.c_str());

  for (;;) {
    Job job;
    {
      std::unique_lock<std::mutex> lock(mutex_);
      cv_.wait(lock, [this] { return stop_ || !jobs_.empty(); });
      if (stop_) break;
      job = std::move(jobs_.front());
      jobs_.pop_front();
    }
    RenderOutcome outcome = execute(job.request);
    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (job.sync) {
        syncOutcome_ = std::move(outcome);
        syncDone_ = true;
      } else {
        done_.push_back(AsyncRenderResult{job.jobId, std::move(outcome)});
        if (done_.size() > 256) done_.pop_front(); // audio thread stalled: drop the oldest (stale) results
      }
    }
    if (job.sync) syncCv_.notify_all();
  }

  {
    std::lock_guard<std::mutex> lock(mutex_);
    js_.reset();
    done_.clear();
    jobs_.clear();
    loaded_ = false;
  }
}

} // namespace instrum
