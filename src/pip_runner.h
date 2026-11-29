// Picture in picture for any page with a <video> (⇧⌘P, View menu, command bar, tab menu).
//
// The page's own DevTools session (the one CEF shares among Roar's observers) auto-attaches to every
// out-of-process iframe (flat sessions), so a player in a cross-origin embed is reachable too. In each frame of
// each target the scripts run in an isolated world: the page can't see them. A site that replaced or
// deleted HTMLVideoElement.prototype.requestPictureInPicture in its own world can't stop them. A survey finds
// the best video per frame (playing beats paused, then visible area), then one evaluate with userGesture enters
// picture in picture in the winning frame, or leaves it when a frame already has it. disablePictureInPicture
// is cleared first. When the site had set it, its enterpictureinpicture handlers are kept off that one
// event so they can't close the window again. Only a Permissions-Policy that turns the feature off still wins
// ("blocked"); Controller::OnPipResult floats the tab instead.
//
// Everything runs on the UI thread. Ids sent with SendDevToolsMessage start far above CEF's own counter for
// ExecuteDevToolsMethod, so they never collide with another observer's calls.
#pragma once

#include <algorithm>
#include <functional>
#include <map>
#include <set>
#include <string>
#include <vector>

#include "include/base/cef_callback.h"
#include "include/cef_browser.h"
#include "include/cef_devtools_message_observer.h"
#include "include/cef_parser.h"
#include "include/cef_task.h"
#include "include/wrapper/cef_closure_task.h"

namespace roar {

class PipRunner : public CefDevToolsMessageObserver {
 public:
  // |done| gets "enter", "exit", "none" (no video), "blocked" (the page's policy forbids it) or "error".
  using Done = std::function<void(const std::string&)>;

  static void Run(CefRefPtr<CefBrowser> browser, Done done) {
    CefRefPtr<PipRunner> runner = new PipRunner(browser, std::move(done));
    runner->registration_ = browser->GetHost()->AddDevToolsMessageObserver(runner);
    runner->Start();
  }

  // Decides at once whether a message is this run's (so other observers never see it), then handles it in a
  // posted task: calls sent from inside an observer callback can be dropped (observer reentrancy).
  bool OnDevToolsMessage(CefRefPtr<CefBrowser> browser, const void* message, size_t message_size) override {
    if (finished_) return false;
    auto value = CefParseJSON(message, message_size, JSON_PARSER_RFC);
    auto msg = value && value->GetType() == VTYPE_DICTIONARY ? value->GetDictionary() : nullptr;
    if (!msg) return false;
    bool mine = false;
    if (msg->GetType("id") == VTYPE_INT) {
      mine = pending_.count(msg->GetInt("id")) > 0;
    } else if (msg->GetString("method") == "Target.attachedToTarget") {
      mine = true;
    } else if (msg->GetType("sessionId") == VTYPE_STRING) {
      std::string s = msg->GetString("sessionId");
      mine = std::find(sessions_.begin(), sessions_.end(), s) != sessions_.end();  // Events of frames attached here.
    }
    if (mine) CefPostTask(TID_UI, base::BindOnce(&PipRunner::Handle, CefRefPtr<PipRunner>(this), value));
    return mine;
  }
  void OnDevToolsAgentDetached(CefRefPtr<CefBrowser> browser) override { Finish("error", false); }

 private:
  enum Kind { kAttach, kTree, kWorld, kSurvey, kAct, kOther };
  struct Request {
    Kind kind = kOther;
    std::string session;
    int context = 0;
  };
  struct Candidate {
    std::string session;
    int context = 0;
    double score = -1;
    bool active = false;
  };

  PipRunner(CefRefPtr<CefBrowser> browser, Done done) : browser_(browser), done_(std::move(done)) {}

  void Handle(CefRefPtr<CefValue> value) {
    if (finished_) return;
    auto msg = value->GetDictionary();
    if (msg->GetType("id") == VTYPE_INT) {
      auto it = pending_.find(msg->GetInt("id"));
      if (it == pending_.end()) return;
      Request req = it->second;
      pending_.erase(it);
      return OnResult(req, msg->GetDictionary("result"));
    }
    if (msg->GetString("method") != "Target.attachedToTarget") return;
    auto params = msg->GetDictionary("params");
    auto info = params ? params->GetDictionary("targetInfo") : nullptr;
    std::string child = params ? params->GetString("sessionId").ToString() : "";
    if (child.empty()) return;
    sessions_.push_back(child);
    if (info && info->GetString("type") == "iframe") Survey(child);  // Workers and the like are only detached.
  }

  void Start() {
    Survey("");
    // A frame that never answers (a hung renderer) must not leave the session attached.
    CefPostDelayedTask(TID_UI, base::BindOnce(&PipRunner::Finish, CefRefPtr<PipRunner>(this), std::string("error"), true),
                       4000);
  }

  // Auto-attach below this target too (nested cross-origin frames), then look at each of its frames.
  void Survey(const std::string& session) {
    auto attach = CefDictionaryValue::Create();
    attach->SetBool("autoAttach", true);
    attach->SetBool("waitForDebuggerOnStart", false);
    attach->SetBool("flatten", true);
    Send(session, "Target.setAutoAttach", attach, {kAttach, session});
    Send(session, "Page.getFrameTree", CefDictionaryValue::Create(), {kTree, session});
  }

  void CollectFrames(CefRefPtr<CefDictionaryValue> node, std::vector<std::string>* ids) {
    if (!node) return;
    if (auto frame = node->GetDictionary("frame")) ids->push_back(frame->GetString("id"));
    if (auto kids = node->GetList("childFrames"))
      for (size_t i = 0; i < kids->GetSize(); ++i) CollectFrames(kids->GetDictionary(i), ids);
  }

  void OnResult(const Request& req, CefRefPtr<CefDictionaryValue> result) {
    if (finished_) return;
    if (req.kind == kTree && result) {
      std::vector<std::string> frames;
      CollectFrames(result->GetDictionary("frameTree"), &frames);
      for (const auto& id : frames) {
        // A frame of another process shows in this tree too; making a world there fails; its own session
        // covers it.
        auto params = CefDictionaryValue::Create();
        params->SetString("frameId", id);
        params->SetString("worldName", "roar-pip");
        Send(req.session, "Page.createIsolatedWorld", params, {kWorld, req.session});
      }
    } else if (req.kind == kWorld && result && result->GetType("executionContextId") == VTYPE_INT) {
      int context = result->GetInt("executionContextId");
      Evaluate(req.session, context, std::string("(() => {") + kPick + "\n  const v = pick();" +
                                         " return { active: !!document.pictureInPictureElement, score: v ? v.score : -1 };\n})()",
               false, {kSurvey, req.session, context});
    } else if (req.kind == kSurvey) {
      auto inner = result ? result->GetDictionary("result") : nullptr;
      auto value = inner ? inner->GetDictionary("value") : nullptr;
      if (value) {
        Candidate c{req.session, req.context, value->GetDouble("score"), value->GetBool("active")};
        if (value->GetType("score") == VTYPE_INT) c.score = value->GetInt("score");
        candidates_.push_back(c);
      }
    } else if (req.kind == kAct) {
      auto inner = result ? result->GetDictionary("result") : nullptr;
      std::string out = inner && inner->GetType("value") == VTYPE_STRING ? inner->GetString("value").ToString() : "error";
      return Finish(out, false);
    }
    if (!acting_ && !Surveying()) Decide();
  }

  bool Surveying() const {
    for (const auto& [id, req] : pending_)
      if (req.kind == kAttach || req.kind == kTree || req.kind == kWorld || req.kind == kSurvey) return true;
    return false;
  }

  void Decide() {
    acting_ = true;
    for (const auto& c : candidates_)
      if (c.active)
        return Evaluate(c.session, c.context,
                        "(async () => { await document.exitPictureInPicture(); return 'exit'; })()", true,
                        {kAct, c.session, c.context});
    const Candidate* best = nullptr;
    for (const auto& c : candidates_)
      if (c.score >= 0 && (!best || c.score > best->score)) best = &c;
    if (!best) return Finish("none", false);
    std::string script = std::string("(async () => {") + kPick + R"JS(
  const v = pick()?.v;
  if (!v) return 'none';
  const off = v.disablePictureInPicture || v.hasAttribute('disablepictureinpicture');
  v.removeAttribute('disablepictureinpicture');
  v.disablePictureInPicture = false;
  if (!document.pictureInPictureEnabled) return 'blocked';
  // The site turned picture in picture off: its handlers would only close the window again.
  if (off) addEventListener('enterpictureinpicture', (e) => e.stopImmediatePropagation(), { capture: true, once: true });
  try { await HTMLVideoElement.prototype.requestPictureInPicture.call(v); return 'enter'; }
  catch (e) { return e && e.name === 'NotAllowedError' && !document.pictureInPictureEnabled ? 'blocked' : 'error:' + (e && e.message); }
})())JS";
    Evaluate(best->session, best->context, script, true, {kAct, best->session, best->context});
  }

  void Evaluate(const std::string& session, int context, const std::string& expression, bool gesture, Request req) {
    auto params = CefDictionaryValue::Create();
    params->SetString("expression", expression);
    params->SetInt("contextId", context);
    params->SetBool("returnByValue", true);
    params->SetBool("awaitPromise", true);
    if (gesture) params->SetBool("userGesture", true);  // The API wants a user activation in that frame.
    Send(session, "Runtime.evaluate", params, req);
  }

  void Send(const std::string& session, const std::string& method, CefRefPtr<CefDictionaryValue> params, Request req) {
    static int next_id = 1500000000;
    int id = ++next_id;
    auto msg = CefDictionaryValue::Create();
    msg->SetInt("id", id);
    msg->SetString("method", method);
    msg->SetDictionary("params", params);
    if (!session.empty()) msg->SetString("sessionId", session);
    auto value = CefValue::Create();
    value->SetDictionary(msg);
    std::string json = CefWriteJSON(value, JSON_WRITER_DEFAULT).ToString();
    pending_[id] = req;
    if (!browser_->GetHost()->SendDevToolsMessage(json.data(), json.size())) {
      pending_.erase(id);
      Finish("error", false);
    }
  }

  void Finish(std::string result, bool timeout) {
    if (finished_) return;
    finished_ = true;
    pending_.clear();
    // Detach what this run attached; detaching a frame detaches the frames below it.
    for (const auto& s : sessions_) {
      auto params = CefDictionaryValue::Create();
      params->SetString("sessionId", s);
      SendQuiet("Target.detachFromTarget", params);
    }
    auto off = CefDictionaryValue::Create();
    off->SetBool("autoAttach", false);
    off->SetBool("waitForDebuggerOnStart", false);
    SendQuiet("Target.setAutoAttach", off);
    if (timeout && result == "error") result = "error:timeout";
    if (done_) CefPostTask(TID_UI, base::BindOnce([](Done done, std::string r) { done(r); }, std::move(done_), result));
    // Dropping the registration from inside its own callback can trip the observer list (PreviewShot).
    CefPostTask(TID_UI, base::BindOnce([](CefRefPtr<CefRegistration>) {}, std::move(registration_)));
    browser_ = nullptr;
  }

  // Fire and forget: the answers carry ids nobody waits for, so they pass through to the other observers, who
  // ignore ids they didn't send.
  void SendQuiet(const std::string& method, CefRefPtr<CefDictionaryValue> params) {
    if (!browser_) return;
    static int quiet_id = 1900000000;
    auto msg = CefDictionaryValue::Create();
    msg->SetInt("id", ++quiet_id);
    msg->SetString("method", method);
    msg->SetDictionary("params", params);
    auto value = CefValue::Create();
    value->SetDictionary(msg);
    std::string json = CefWriteJSON(value, JSON_WRITER_DEFAULT).ToString();
    browser_->GetHost()->SendDevToolsMessage(json.data(), json.size());
  }

  // pick(): the frame's best video as { v, score }, open shadow roots included. Playing with sound beats
  // playing muted (a looping banner), which beats loaded but paused; then the visible area decides.
  static constexpr const char* kPick = R"JS(
  const pick = () => {
    const vids = [];
    const walk = (root) => {
      vids.push(...root.querySelectorAll('video'));
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
    };
    walk(document);
    let best = null;
    for (const v of vids) {
      if (!(v.readyState > 0)) continue;
      const r = v.getBoundingClientRect();
      const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
      const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      const playing = !v.paused && !v.ended;
      const score = (playing ? 4e8 : 0) + (playing && !v.muted && v.volume > 0 ? 2e8 : 0) + Math.min(w * h, 1e8);
      if (!best || score > best.score) best = { v, score };
    }
    return best;
  };)JS";

  CefRefPtr<CefBrowser> browser_;
  Done done_;
  CefRefPtr<CefRegistration> registration_;
  std::map<int, Request> pending_;
  std::vector<std::string> sessions_;
  std::vector<Candidate> candidates_;
  bool acting_ = false;
  bool finished_ = false;
  IMPLEMENT_REFCOUNTING(PipRunner);
};

}  // namespace roar
