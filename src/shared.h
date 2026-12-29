// Code shared by the browser process and the helper processes.
#pragma once

#include <map>
#include <string>
#include <utility>

#include "include/cef_app.h"
#include "include/wrapper/cef_message_router.h"

namespace roar {

// Internal UI is served from roar://ui/<file>.
inline constexpr char kScheme[] = "roar";
inline constexpr char kUiOrigin[] = "roar://ui/";
// Renderers get the key passthrough list (key_passthrough.h) at launch, as commas, on this switch.
inline constexpr char kKeyPassSwitch[] = "roar-key-passthrough";

CefMessageRouterConfig RouterConfig();
bool IsWebStore(const std::string& url);
void RegisterSchemes(CefRawPtr<CefSchemeRegistrar> registrar);

// CefApp used by helper processes: scheme registration plus the renderer side
// of the message router, which exposes window.roarQuery to every frame.
class RendererApp : public CefApp, public CefRenderProcessHandler, public CefLoadHandler {
 public:
  RendererApp() = default;

  void OnRegisterCustomSchemes(CefRawPtr<CefSchemeRegistrar> registrar) override {
    RegisterSchemes(registrar);
  }
  CefRefPtr<CefRenderProcessHandler> GetRenderProcessHandler() override { return this; }
  CefRefPtr<CefLoadHandler> GetLoadHandler() override { return this; }

  void OnWebKitInitialized() override;
  void OnContextCreated(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                        CefRefPtr<CefV8Context> context) override;
  void OnContextReleased(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                         CefRefPtr<CefV8Context> context) override;
  bool OnProcessMessageReceived(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                                CefProcessId source_process,
                                CefRefPtr<CefProcessMessage> message) override;

  // CefLoadHandler
  void OnLoadStart(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, TransitionType transition_type) override;
  void OnLoadEnd(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, int http_status) override;

 private:
  void ArmLinkPair(CefRefPtr<CefFrame> frame);

  CefRefPtr<CefMessageRouterRendererSide> router_;
  // Frame id -> its context and link_pair.h's control function there.
  std::map<std::string, std::pair<CefRefPtr<CefV8Context>, CefRefPtr<CefV8Value>>> link_pairs_;
  IMPLEMENT_REFCOUNTING(RendererApp);
};

}  // namespace roar
