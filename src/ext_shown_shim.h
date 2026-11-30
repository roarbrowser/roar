// What extensions' service workers are told the current window is. Every Roar tab is a Chromium window of its own,
// and Chromium's "current" or "last focused" window is whichever tab window was last activated, which is not always
// the tab Roar shows: a DevTools client's Page.bringToFront or Target.activateTarget on a background tab makes that
// tab current, and a tab shown while Roar is behind another app stays behind the old one until Roar comes back.
// Bitwarden reads the current window for everything: ⇧⌘L fills "the active tab in the current window" (it ignores
// the tab chrome.commands passes), and the inline menu opens in, and loads logins for, that same tab. So it filled,
// or opened its menu in, a tab the person could not see, and the page in front got nothing or "No items".
// This shim runs in every extension's service worker (action_watch.cc puts it in over Roar's DevTools pipe):
// tabs.query on the current or last focused window and windows.getCurrent, getLastFocused and get(WINDOW_ID_CURRENT)
// answer with the window of the tab Roar shows. Roar keeps globalThis.__roarShown up to date: [{id, ghost}], the
// windows it showed, newest first. The first one this extension can see wins (spaces have their own profiles, so a
// worker may not see the newest); a ghost tab in front that it can't see answers no current tab, never a tab
// behind it. With no list yet, Chromium's own answer stands. The action popup has its own shim
// (ExtensionPopupViewDelegate).
#pragma once

namespace roar {

inline constexpr char kShownWindowShim[] = R"JS((() => {
  const tabs = globalThis.chrome && chrome.tabs, wins = globalThis.chrome && chrome.windows;
  if (!tabs || !wins || typeof tabs.query !== 'function' || tabs.query.roarShown) return;
  if (!Array.isArray(globalThis.__roarShown)) globalThis.__roarShown = [];
  const CURRENT = wins.WINDOW_ID_CURRENT;
  const query = tabs.query.bind(tabs), get = wins.get.bind(wins);
  // A window id, null when no tab is current (a ghost tab this extension can't see is in front), or undefined to
  // keep Chromium's answer.
  const shown = async () => {
    for (const w of globalThis.__roarShown) {
      if (!w || typeof w.id !== 'number') continue;
      if ((await query({ windowId: w.id }).catch(() => [])).length) return w.id;
      if (w.ghost) return null;
    }
    return undefined;
  };
  const isCurrent = (i) => !!i && typeof i === 'object' && (i.currentWindow === true || i.lastFocusedWindow === true || i.windowId === CURRENT);
  tabs.query = function (info, cb) {
    if (typeof info === 'function') cb = info, info = {};
    if (!isCurrent(info)) return typeof cb === 'function' ? query(info, cb) : query(info);
    const plan = shown().then((id) => {
      if (id === null) return null;
      if (id === undefined) return info;
      const { currentWindow, lastFocusedWindow, ...rest } = info;
      return { ...rest, windowId: id };
    });
    if (typeof cb === 'function') return void plan.then((q) => (q ? query(q, cb) : cb([])));
    return plan.then((q) => (q ? query(q) : []));
  };
  tabs.query.roarShown = true;
  // |lead|: the window id comes first (windows.get) and only WINDOW_ID_CURRENT is changed.
  const wrap = (name, lead) => {
    const native = typeof wins[name] === 'function' ? wins[name].bind(wins) : null;
    if (!native) return;
    wins[name] = function (...args) {
      const cb = typeof args[args.length - 1] === 'function' ? args.pop() : undefined;
      const call = (f, a) => (cb ? f(...a, cb) : f(...a));
      if (lead && args[0] !== CURRENT) return call(native, args);
      const opts = lead ? args[1] : args[0];
      const plan = shown().then((id) => (typeof id === 'number' ? [get, opts === undefined ? [id] : [id, opts]] : [native, args]));
      if (cb) return void plan.then(([f, a]) => call(f, a));
      return plan.then(([f, a]) => call(f, a));
    };
  };
  wrap('getCurrent', false);
  wrap('getLastFocused', false);
  wrap('get', true);
})())JS";

}  // namespace roar
