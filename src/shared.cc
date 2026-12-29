#include "shared.h"

#include "key_passthrough.h"
#include "link_pair.h"

namespace roar {

CefMessageRouterConfig RouterConfig() {
  CefMessageRouterConfig config;
  config.js_query_function = "roarQuery";
  config.js_cancel_function = "roarQueryCancel";
  return config;
}

// The Chrome Web Store nags non-Google Chromium builds with "Switch to Chrome?".
// Spoofing the brand hints doesn't stop it, so Roar dismisses the nag instead.
bool IsWebStore(const std::string& url) {
  return url.rfind("https://chromewebstore.google.com/", 0) == 0;
}

void RegisterSchemes(CefRawPtr<CefSchemeRegistrar> registrar) {
  // No CORS or fetch access: web pages have no business reading Roar's UI.
  registrar->AddCustomScheme(kScheme, CEF_SCHEME_OPTION_STANDARD | CEF_SCHEME_OPTION_SECURE |
                                          CEF_SCHEME_OPTION_DISPLAY_ISOLATED);
}

namespace {
// Web pages only: Roar's, Chrome's and extensions' own pages keep their clicks.
bool TakesLinkPair(CefRefPtr<CefFrame> frame) {
  std::string url = frame->GetURL();
  for (const char* own : {"roar:", "chrome:", "chrome-extension:", "chrome-untrusted:", "devtools:"})
    if (url.rfind(own, 0) == 0) return false;
  return true;
}

// link_pair.h's send(kind, a, b).
class LinkPairSend : public CefV8Handler {
 public:
  bool Execute(const CefString& name, CefRefPtr<CefV8Value> object, const CefV8ValueList& args,
               CefRefPtr<CefV8Value>& retval, CefString& exception) override {
    auto context = CefV8Context::GetCurrentContext();
    auto frame = context ? context->GetFrame() : nullptr;
    if (!frame || !frame->IsValid() || args.size() != 3) return true;
    auto message = CefProcessMessage::Create(kLinkPairMessage);
    for (size_t i = 0; i < 3; ++i)
      message->GetArgumentList()->SetString(i, args[i]->IsString() ? args[i]->GetStringValue() : CefString());
    frame->SendProcessMessage(PID_BROWSER, message);
    return true;
  }

 private:
  IMPLEMENT_REFCOUNTING(LinkPairSend);
};
}  // namespace

void RendererApp::OnWebKitInitialized() {
  router_ = CefMessageRouterRendererSide::Create(RouterConfig());
}

void RendererApp::OnContextCreated(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                                   CefRefPtr<CefV8Context> context) {
  router_->OnContextCreated(browser, frame, context);
  // The page's own world only: an extension's content script gets a context here too, and two copies would share the clicks.
  CefRefPtr<CefV8Context> main = TakesLinkPair(frame) ? frame->GetV8Context() : nullptr;
  if (main && main->IsSame(context) && context->Enter()) {
#if defined(__APPLE__)
    constexpr bool kMac = true;
#else
    constexpr bool kMac = false;
#endif
    CefRefPtr<CefV8Value> make, control;
    CefRefPtr<CefV8Exception> error;
    if (context->Eval(kLinkPairJs, "", 0, make, error) && make && make->IsFunction())
      control = make->ExecuteFunction(nullptr, {CefV8Value::CreateFunction("send", new LinkPairSend), CefV8Value::CreateBool(kMac)});
    if (control && control->IsFunction()) {
      link_pairs_[frame->GetIdentifier().ToString()] = {context, control};
      control->ExecuteFunction(nullptr, {CefV8Value::CreateString("arm")});
    }
    context->Exit();
  }
  // A key passthrough site (key_passthrough.h) knows Roar gives it ⌘Q, ⌘W, ⌘H and ⌘M before its scripts run.
  static const std::string key_pass = CefCommandLine::GetGlobalCommandLine()->GetSwitchValue(kKeyPassSwitch);
  if (frame->IsMain() && OriginListed(key_pass, UrlOrigin(frame->GetURL().ToString())) && context->Enter()) {
    context->GetGlobal()->SetValue("__roarKeyPassthrough", CefV8Value::CreateBool(true), V8_PROPERTY_ATTRIBUTE_NONE);
    context->Exit();
  }
  if (!frame->IsMain() || !IsWebStore(frame->GetURL().ToString())) return;
  frame->ExecuteJavaScript(
      "new MutationObserver(() => {"
      " for (const d of document.querySelectorAll('[role=dialog]'))"
      "  if (d.innerText.startsWith('Switch to Chrome?'))"
      "   [...d.querySelectorAll('button')].find((b) => b.innerText.trim() === 'No thanks')?.click();"
      " for (const e of document.querySelectorAll('div'))"
      "  if (!e.children.length && e.textContent.startsWith('Switch to Chrome to install')) e.style.display = 'none';"
      "}).observe(document, {childList: true, subtree: true});",
      frame->GetURL(), 0);
}

void RendererApp::OnContextReleased(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                                    CefRefPtr<CefV8Context> context) {
  router_->OnContextReleased(browser, frame, context);
  auto it = link_pairs_.find(frame->GetIdentifier().ToString());
  if (it != link_pairs_.end() && it->second.first->IsSame(context)) link_pairs_.erase(it);
}

// A page without scripts has no context until something asks for one, and a document that took over its frame's window
// from about:blank dropped the listeners.
void RendererApp::ArmLinkPair(CefRefPtr<CefFrame> frame) {
  if (!TakesLinkPair(frame)) return;
  auto context = frame->GetV8Context();
  auto it = link_pairs_.find(frame->GetIdentifier().ToString());
  if (context && it != link_pairs_.end() && it->second.first->IsSame(context))
    it->second.second->ExecuteFunctionWithContext(context, nullptr, {CefV8Value::CreateString("arm")});
}

void RendererApp::OnLoadStart(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, TransitionType) {
  ArmLinkPair(frame);
}

void RendererApp::OnLoadEnd(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, int) {
  ArmLinkPair(frame);
}

bool RendererApp::OnProcessMessageReceived(CefRefPtr<CefBrowser> browser,
                                           CefRefPtr<CefFrame> frame,
                                           CefProcessId source_process,
                                           CefRefPtr<CefProcessMessage> message) {
  if (message->GetName() == kLinkPairMessage) {
    auto it = link_pairs_.find(frame->GetIdentifier().ToString());
    if (it == link_pairs_.end()) return true;
    auto [context, control] = it->second;  // A copy: the call can run page code that replaces the entry.
    if (context->IsValid() && context->Enter()) {
      control->ExecuteFunction(nullptr, {CefV8Value::CreateString(message->GetArgumentList()->GetString(0))});
      context->Exit();
    }
    return true;
  }
  return router_->OnProcessMessageReceived(browser, frame, source_process, message);
}

}  // namespace roar
