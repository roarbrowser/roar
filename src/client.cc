#include "client.h"

#include "include/cef_parser.h"
#include "include/wrapper/cef_helpers.h"

#include "controller.h"
#include "key_passthrough.h"
#include "link_pair.h"
#include "platform.h"
#include "shared.h"
#include "state.h"

#include <set>

namespace roar {

namespace {

class QueryHandler : public CefMessageRouterBrowserSide::Handler {
 public:
  bool OnQuery(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, int64_t query_id,
               const CefString& request, bool persistent,
               CefRefPtr<Callback> callback) override {
    return Controller::Get()->HandleQuery(browser, frame, query_id, request, callback);
  }
  void OnQueryCanceled(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame>, int64_t query_id) override {
    Controller::Get()->CancelChat(browser->GetIdentifier(), query_id);
  }
};

}  // namespace

Client::Client() {
  router_ = CefMessageRouterBrowserSide::Create(RouterConfig());
  handler_ = std::make_unique<QueryHandler>();
  router_->AddHandler(handler_.get(), false);
}

bool Client::OnProcessMessageReceived(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                                      CefProcessId source_process,
                                      CefRefPtr<CefProcessMessage> message) {
  if (message->GetName() == kLinkPairMessage) {
    auto args = message->GetArgumentList();
    Controller::Get()->OnLinkPair(browser, frame, args->GetString(0), args->GetString(1), args->GetString(2));
    return true;
  }
  return router_->OnProcessMessageReceived(browser, frame, source_process, message);
}

bool MailClickAllowed(CefRefPtr<CefBrowser> browser, const std::string& nonce);  // controller.cc
bool HandleMailConsole(CefRefPtr<CefBrowser> browser, const std::string& text);

// A Gmail tab running mail-act.js asks for a real click (Gmail ignores scripted
// ones): "__roar_click__ <nonce> <x> <y>" in CSS pixels, with the nonce Roar gave that run.
bool Client::OnConsoleMessage(CefRefPtr<CefBrowser> browser, cef_log_severity_t level, const CefString& message,
                              const CefString& source, int line) {
  return HandleMailConsole(browser, message.ToString());
}

// Shared with the hidden Gmail pages (MailPageClient in controller.cc).
bool HandleMailConsole(CefRefPtr<CefBrowser> browser, const std::string& text) {
  static const std::string kPrefix = "__roar_click__ ", kResult = "__roar_result__ ", kOutlook = "__roar_outlook__ ", kOtp = "__roar_otp__ ";
  if (text.rfind(kOtp, 0) == 0) {
    Controller::Get()->OnOtp(browser, text.substr(kOtp.size()));
    return true;
  }
  if (text.rfind(kOutlook, 0) == 0) {
    Controller::Get()->OnOutlookMail(browser, text.substr(kOutlook.size()));
    return true;
  }
  if (text.rfind(kResult, 0) == 0) {
    Controller::Get()->OnMailResult(browser, text.substr(kResult.size()));
    return true;
  }
  if (text.rfind(kPrefix, 0) != 0) return false;
  double x = 0, y = 0;
  char nonce[65] = {0};
  if (sscanf(text.c_str() + kPrefix.size(), "%64s %lf %lf", nonce, &x, &y) == 3 && MailClickAllowed(browser, nonce))
    Controller::Get()->OnMailClick(browser, x, y);
  return true;
}

void Client::OnTitleChange(CefRefPtr<CefBrowser> browser, const CefString& title) {
  Controller::Get()->OnTitle(browser, title);
}

void Client::OnAddressChange(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                             const CefString& url) {
  if (frame->IsMain()) Controller::Get()->OnAddress(browser, url);
}

void Client::OnFaviconURLChange(CefRefPtr<CefBrowser> browser,
                                const std::vector<CefString>& icon_urls) {
  Controller::Get()->OnFavicon(browser, icon_urls.empty() ? "" : icon_urls[0].ToString());
}

void Client::OnDraggableRegionsChanged(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                                       const std::vector<CefDraggableRegion>& regions) {
  Controller::Get()->OnDraggableRegions(browser, regions);
}

void Client::OnBeforeContextMenu(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                                 CefRefPtr<CefContextMenuParams> params,
                                 CefRefPtr<CefMenuModel> model) {
  Controller::Get()->BuildContextMenu(browser, frame, params, model);
}

// Test hook (tests/link_pair_test.mjs): a native menu would hold a headless run, so the test reads and picks from its model.
bool Client::RunContextMenu(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                            CefRefPtr<CefContextMenuParams> params, CefRefPtr<CefMenuModel> model,
                            CefRefPtr<CefRunContextMenuCallback> callback) {
  static const bool test = getenv("ROAR_MENU_TEST") != nullptr;
  if (test) Controller::Get()->HoldTestMenu(model, callback);
  return test;
}

bool Client::OnContextMenuCommand(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                                  CefRefPtr<CefContextMenuParams> params, int command_id,
                                  EventFlags event_flags) {
  return Controller::Get()->OnContextMenuCommand(browser, frame, params, command_id);
}

bool Client::OnBeforeDownload(CefRefPtr<CefBrowser> browser, CefRefPtr<CefDownloadItem> item,
                              const CefString& suggested_name,
                              CefRefPtr<CefBeforeDownloadCallback> callback) {
  return Controller::Get()->OnBeforeDownload(browser, item, suggested_name, callback);
}

void Client::OnDownloadUpdated(CefRefPtr<CefBrowser> browser, CefRefPtr<CefDownloadItem> item,
                               CefRefPtr<CefDownloadItemCallback> callback) {
  Controller::Get()->OnDownloadUpdated(item, callback);
}

void Client::OnFindResult(CefRefPtr<CefBrowser> browser, int identifier, int count,
                          const CefRect& selectionRect, int activeMatchOrdinal,
                          bool finalUpdate) {
  Controller::Get()->OnFindResult(browser, identifier, count, activeMatchOrdinal);
}

bool Client::OnAutoResize(CefRefPtr<CefBrowser> browser, const CefSize& new_size) {
  return Controller::Get()->OnExtensionPopupResize(browser, new_size);
}

bool Client::OnPreKeyEvent(CefRefPtr<CefBrowser> browser, const CefKeyEvent& event,
                           CefEventHandle os_event, bool* is_keyboard_shortcut) {
  return Controller::Get()->OnKey(browser, event, platform::KeyEventTime(os_event));
}

namespace {
bool IsDuckDuckGoResults(const std::string& url) {
  for (const char* prefix : {"https://duckduckgo.com/?", "https://www.duckduckgo.com/?",
                             "https://html.duckduckgo.com/", "https://lite.duckduckgo.com/"})
    if (url.rfind(prefix, 0) == 0) return true;
  return false;
}
}  // namespace

bool Client::OnBeforePopup(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                           int popup_id, const CefString& target_url,
                           const CefString& target_frame_name,
                           cef_window_open_disposition_t target_disposition, bool user_gesture,
                           const CefPopupFeatures& popupFeatures, CefWindowInfo& windowInfo,
                           CefRefPtr<CefClient>& client, CefBrowserSettings& settings,
                           CefRefPtr<CefDictionaryValue>& extra_info,
                           bool* no_javascript_access) {
  // Only Roar's own pages may open Roar pages; cancel the popup otherwise.
  if (target_url.ToString().rfind("roar:", 0) == 0 &&
      browser->GetMainFrame()->GetURL().ToString().rfind(kUiOrigin, 0) != 0)
    return true;
  // A DuckDuckGo result opens in place, even with DuckDuckGo's "open in new tab"
  // setting on; ⌘-click still asks for a background tab.
  if (target_disposition == CEF_WOD_NEW_FOREGROUND_TAB && frame && frame->IsMain() &&
      IsDuckDuckGoResults(frame->GetURL())) {
    frame->LoadURL(target_url);
    return true;
  }
  // A site allowed pop-ups (site menu) keeps its opener for tab dispositions too: cancelling here
  // gave window.open() null, so the page showed "pop-up blocked" and the tab sat on about:blank.
  std::string opener_url = browser->GetMainFrame()->GetURL();
  if (target_disposition != CEF_WOD_NEW_BACKGROUND_TAB && opener_url.rfind("http", 0) == 0 &&
      browser->GetHost()->GetRequestContext()->GetContentSetting(opener_url, opener_url, CEF_CONTENT_SETTING_TYPE_POPUPS) ==
          CEF_CONTENT_SETTING_VALUE_ALLOW)
    return false;
  // Outlook's pop-outs (Edit draft, pop out a message) call window.open('' or 'about:blank') with no
  // window features, keep the window and write the page into it or point it somewhere. Reopening it
  // by URL gave window.open() null, so the opener threw and the new tab sat on about:blank. Let
  // Chromium make the popup instead: AdoptPopup turns it into a Roar tab with its opener.
  std::string target = target_url.ToString();
  if (target_disposition != CEF_WOD_NEW_BACKGROUND_TAB && opener_url.rfind("http", 0) == 0 &&
      (target.empty() || target == "about:blank"))
    return false;
  switch (target_disposition) {
    case CEF_WOD_NEW_FOREGROUND_TAB:
    case CEF_WOD_NEW_BACKGROUND_TAB:
    case CEF_WOD_NEW_WINDOW:
    case CEF_WOD_SINGLETON_TAB:
    {
      // Links from a ghost tab open as ghost tabs.
      Controller::Get()->NewTabFrom(browser, target_url,
                                    target_disposition != CEF_WOD_NEW_BACKGROUND_TAB);
    }
      return true;
    default:
      // Scripted popups (sign-in flows, document picture-in-picture) keep
      // their opener and get a default window.
      return false;
  }
}

void Client::OnAfterCreated(CefRefPtr<CefBrowser> browser) {
  CEF_REQUIRE_UI_THREAD();
  Controller::Get()->OnBrowserCreated(browser);
}

void Client::OnBeforeClose(CefRefPtr<CefBrowser> browser) {
  CEF_REQUIRE_UI_THREAD();
  router_->OnBeforeClose(browser);
  Controller::Get()->OnBrowserClosed(browser);
}

void Client::OnLoadingStateChange(CefRefPtr<CefBrowser> browser, bool isLoading, bool canGoBack,
                                  bool canGoForward) {
  Controller::Get()->OnLoading(browser, isLoading, canGoBack, canGoForward);
}

// A key passthrough site (key_passthrough.h) locks the keyboard without asking: listing it said yes. Every
// other prompt is Chrome's own.
bool Client::OnShowPermissionPrompt(CefRefPtr<CefBrowser> browser, uint64_t prompt_id, const CefString& requesting_origin,
                                    uint32_t requested_permissions, CefRefPtr<CefPermissionPromptCallback> callback) {
  if (requested_permissions != CEF_PERMISSION_TYPE_KEYBOARD_LOCK ||
      !OriginListed(State::Get().settings.key_passthrough, UrlOrigin(requesting_origin.ToString())))
    return false;
  callback->Continue(CEF_PERMISSION_RESULT_ACCEPT);
  return true;
}

// A new document (never a same-page navigation) in the main frame.
void Client::OnLoadStart(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, TransitionType transition_type) {
  Controller::Get()->LinkPairLeft(browser, frame);
  if (frame->IsMain()) Controller::Get()->OnPageStart(browser);
}

bool Client::OnBeforeBrowse(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                            CefRefPtr<CefRequest> request, bool user_gesture, bool is_redirect) {
  router_->OnBeforeBrowse(browser, frame);
  CefURLParts parts;
  std::string url = request->GetURL();
  // Only Roar opens its own pages in a tab; an agent can't steer a tab it drives into Settings.
  if (frame->IsMain() && Controller::Get()->ForeignUiNavigation(browser, url)) return true;
  if (frame->IsMain() && Controller::Get()->HintNavigation(browser, url)) return true;
  if (frame->IsMain() && Controller::Get()->ExtensionsPageNavigation(browser, url)) return true;
  if (CefParseURL(url, parts)) {
    static const std::set<std::string> kBrowserSchemes = {
        "http", "https", "file", "about", "data", "blob", "javascript", "chrome",
        "chrome-extension", "devtools", "roar", "view-source", "ws", "wss", "ftp", "filesystem"};
    std::string scheme = CefString(&parts.scheme).ToString();
    if (!kBrowserSchemes.count(scheme)) {
      // Chromium only shows ERR_UNKNOWN_URL_SCHEME; ask before handing it to a Mac app.
      if (user_gesture || is_redirect || frame->IsMain()) Controller::Get()->OpenExternal(url);
      // A popup opened only to hand off a link (Outlook's "Edit in Excel desktop
      // app") would stay a blank window.
      std::string current = frame->GetURL();
      if (frame->IsMain() && browser->IsPopup() &&
          (current.empty() || current.rfind("about:blank", 0) == 0))
        browser->GetHost()->CloseBrowser(true);
      return true;
    }
  }
  return false;
}

void Client::OnRenderProcessTerminated(CefRefPtr<CefBrowser> browser, TerminationStatus status,
                                       int error_code, const CefString& error_string) {
  router_->OnRenderProcessTerminated(browser);
  Controller::Get()->LinkPairLeft(browser, browser->GetMainFrame());
}

}  // namespace roar
