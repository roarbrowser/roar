// Two links side by side: ⌥⌘-click a link to mark it, ⌥⌘-click another to open both in a split (Ctrl+Alt on Windows
// and Linux). The renderer runs kLinkPairJs in every web frame before the page's own scripts; it talks to the browser
// process through a native function only its closure holds, so a page can neither call it nor fake a click (trusted
// events only, read through getters taken before the page could replace them). Controller::OnLinkPair decides.
#pragma once

#include <string>
#include <vector>

namespace roar {

// Process message: {kind, a, b} from a frame, {command} to it.
inline constexpr char kLinkPairMessage[] = "roar.linkPair";

// (function(send, mac)) -> ctl(command). send(kind, a, b): 'click' url text | 'menu' url url (the two links in the
// selection under a right-click) | 'text' text (the answer to 'menu') | 'refused' (not a web link) | 'gone' (the
// marked link left the page). ctl: 'arm' (add the listeners; again for a new document in the same window), 'click' or 'menu' (mark the
// link last clicked or right-clicked), 'off'.
inline constexpr char kLinkPairJs[] = R"JS((function (send, mac) {
  'use strict';
  const apply = Reflect.apply, get = (proto, key) => { const f = Object.getOwnPropertyDescriptor(proto, key).get; return (o) => apply(f, o, []); };
  const alt = get(MouseEvent.prototype, 'altKey'), meta = get(MouseEvent.prototype, 'metaKey'), ctrl = get(MouseEvent.prototype, 'ctrlKey'),
    shift = get(MouseEvent.prototype, 'shiftKey'), button = get(MouseEvent.prototype, 'button');
  const listen = EventTarget.prototype.addEventListener, unlisten = EventTarget.prototype.removeEventListener;
  const stop = Event.prototype.stopImmediatePropagation, prevent = Event.prototype.preventDefault, composedPath = Event.prototype.composedPath;
  const every = setInterval, never = clearInterval, win = window;
  const picked = (e) => alt(e) && !shift(e) && (mac ? meta(e) && !ctrl(e) : ctrl(e) && !meta(e)) && button(e) === 0;

  const isLink = (n) => n && n.nodeType === 1 && (n.localName === 'a' || n.localName === 'area') && (n.hasAttribute('href') || n.hasAttribute('xlink:href'));
  const urlOf = (a) => {
    try { return new URL(typeof a.href === 'string' ? a.href : a.href.baseVal, a.baseURI).href; } catch { return ''; }  // An SVG link's href is an object.
  };
  const isWeb = (u) => /^https?:\/\//i.test(u);
  // The link under an event, through open shadow roots and whatever is nested in it. Not in an editor, where a click places the caret.
  const linkOf = (e) => { for (const n of apply(composedPath, e, [])) if (isLink(n)) return n.isContentEditable ? null : n; return null; };
  const textOf = (a) => {
    const img = a.querySelector('img[alt]');
    return String(a.innerText || a.textContent || a.getAttribute('aria-label') || a.getAttribute('title') || (img && img.alt) || '').trim().slice(0, 200);
  };

  let clicked = null, menued = null, mark = null;
  const drop = () => {
    if (!mark) return;
    never(mark.timer);
    apply(unlisten, win, ['scroll', place, true]);
    apply(unlisten, win, ['resize', place, true]);
    mark.host.remove();
    mark = null;
  };
  const rectOf = (a) => {
    const own = a.getBoundingClientRect(), r = document.createRange();
    r.selectNodeContents(a);
    const all = [own, r.getBoundingClientRect()].filter((x) => x.width && x.height);  // An inline link is smaller than the picture in it.
    if (!all.length) return null;
    const left = Math.min(...all.map((x) => x.left)), top = Math.min(...all.map((x) => x.top));
    return { left, top, width: Math.max(...all.map((x) => x.right)) - left, height: Math.max(...all.map((x) => x.bottom)) - top };
  };
  const place = () => {
    if (!mark) return;
    const r = mark.link.isConnected && mark.host.isConnected && urlOf(mark.link) === mark.url && rectOf(mark.link);
    if (!r) { drop(); send('gone', '', ''); return; }
    const s = mark.host.style, at = [r.left - 3, r.top - 3, r.width + 6, r.height + 6].join();
    if (at === mark.at) return;
    mark.at = at;
    s.setProperty('left', r.left - 3 + 'px', 'important');
    mark.badge.style.setProperty('left', Math.max(-16, 1 - r.left) + 'px', 'important');  // Beside the text, not off the page.
    s.setProperty('top', r.top - 3 + 'px', 'important');
    s.setProperty('width', r.width + 6 + 'px', 'important');
    s.setProperty('height', r.height + 6 + 'px', 'important');
  };
  // Styled through CSSOM, which a page's CSP can't refuse, and in the top layer, over the page's own dialogs.
  const css = (el, rules) => { for (const k in rules) el.style.setProperty(k, rules[k], 'important'); };
  const show = (link) => {
    drop();
    if (!link || !link.isConnected || !document.documentElement || !rectOf(link)) return false;
    const host = document.createElement('roar-link-mark'), badge = document.createElement('span');
    css(host, { all: 'initial', position: 'fixed', display: 'block', inset: 'auto', margin: '0', padding: '0', border: '2px solid #ff7a00', 'border-radius': '6px',
      background: 'transparent', overflow: 'visible', 'box-sizing': 'border-box', 'pointer-events': 'none', 'z-index': '2147483647' });
    css(badge, { all: 'initial', position: 'absolute', top: '-11px', width: '18px', height: '18px', 'border-radius': '9px', background: '#ff7a00',
      color: '#2a1604', font: '700 11px/18px -apple-system, system-ui, sans-serif', 'text-align': 'center', 'pointer-events': 'none' });
    badge.textContent = '1';
    host.setAttribute('aria-hidden', 'true');
    host.attachShadow({ mode: 'closed' }).append(badge);
    document.documentElement.append(host);
    try { host.popover = 'manual'; host.showPopover(); } catch {}
    mark = { link, host, badge, url: urlOf(link), at: '', timer: every(place, 300) };  // Follows a layout that moves without a scroll.
    apply(listen, win, ['scroll', place, { capture: true, passive: true }]);
    apply(listen, win, ['resize', place, true]);
    place();
    return !!mark;
  };

  // The whole press is Roar's, so a page that opens links on mousedown doesn't act on it too.
  const press = (e) => {
    if (!e.isTrusted || !picked(e)) return;
    const a = linkOf(e);
    if (!a) return;
    apply(stop, e, []);
    if (e.type !== 'click') return;
    apply(prevent, e, []);
    const url = urlOf(a);
    if (!isWeb(url)) return send('refused', '', '');
    clicked = new WeakRef(a);
    send('click', url, textOf(a));
  };

  // The two different web links in the selection, or null for any other number.
  const selected = () => {
    const sel = win.getSelection(), urls = [];
    if (!sel || sel.isCollapsed) return null;
    for (let i = 0; i < sel.rangeCount; i++) {
      const r = sel.getRangeAt(i), top = r.commonAncestorContainer, el = top.nodeType === 1 ? top : top.parentElement;
      if (!el) continue;
      const around = el.closest('a[href]');
      for (const a of around ? [around] : el.querySelectorAll('a[href], area[href]')) {
        if (!r.intersectsNode(a)) continue;
        // A selection that only touches a link's edge doesn't hold it.
        const part = document.createRange();
        part.selectNodeContents(a);
        if (r.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(r.startContainer, r.startOffset);
        if (r.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(r.endContainer, r.endOffset);
        if (part.collapsed || !(part.toString().trim() || part.cloneContents().querySelector('img, svg, picture, video'))) continue;
        const url = urlOf(a);
        if (isWeb(url) && !urls.includes(url) && urls.push(url) > 2) return null;
      }
    }
    return urls.length === 2 ? urls : null;
  };
  const menu = (e) => {
    if (!e.isTrusted) return;
    const a = linkOf(e), two = selected();
    menued = a && new WeakRef(a);
    if (two) send('menu', two[0], two[1]);
  };
  const leave = (e) => { if (e.isTrusted) drop(); };

  const arm = () => {
    for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) apply(listen, win, [t, press, true]);
    apply(listen, win, ['contextmenu', menu, true]);
    apply(listen, win, ['pagehide', leave, true]);
    apply(observe, rewritten, [document, { childList: true }]);
  };
  // document.open drops every listener and replaces the root element (a frame its parent writes into).
  const observe = MutationObserver.prototype.observe, rewritten = new MutationObserver(arm);

  return (command) => {
    if (command === 'arm') {
      arm();
    } else if (command === 'click') {
      show(clicked && clicked.deref());
    } else if (command === 'menu') {
      const a = menued && menued.deref();
      send('text', a ? textOf(a) : '', show(a) ? 'shown' : '');
    } else {
      drop();
    }
  };
}))JS";

// A page's link text as a menu label: one line, no control or direction characters that could disguise it, cut to
// |max| characters. Falls back to |host|. Ampersands are doubled, or the menu would take them as shortcut marks.
inline std::string LinkLabel(const std::string& text, const std::string& host, size_t max = 40) {
  auto clean = [max](const std::string& in) {
    std::vector<std::string> out;
    bool space = false;
    for (size_t i = 0; i < in.size();) {
      unsigned char c = in[i];
      size_t n = c < 0x80 ? 1 : (c >> 5) == 6 ? 2 : (c >> 4) == 14 ? 3 : (c >> 3) == 30 ? 4 : 0;
      if (!n || i + n > in.size()) { ++i; continue; }
      unsigned cp = n == 1 ? c : c & (0xFF >> (n + 1));
      bool good = true;
      for (size_t k = 1; k < n; ++k) {
        unsigned char d = in[i + k];
        good = good && (d >> 6) == 2;
        cp = cp << 6 | (d & 0x3F);
      }
      if (!good) { ++i; continue; }
      std::string one = in.substr(i, n);
      i += n;
      if (cp <= 0x20 || cp == 0x7F || cp == 0x85 || cp == 0xA0 || cp == 0x2028 || cp == 0x2029 || cp == 0x3000) { space = true; continue; }
      if (cp < 0xA0 && cp > 0x7F) continue;
      if (cp == 0xAD || cp == 0x61C || cp == 0x180E || (cp >= 0x200B && cp <= 0x200F) || (cp >= 0x202A && cp <= 0x202E) || (cp >= 0x2060 && cp <= 0x206F) || cp == 0xFEFF) continue;
      if (cp >= 0xE0000 && cp <= 0xE0FFF) continue;
      if (space && !out.empty()) out.push_back(" ");
      space = false;
      out.push_back(one == "&" ? "&&" : one);
      if (out.size() > max) {
        out.resize(max - 1);
        while (!out.empty() && out.back() == " ") out.pop_back();
        out.push_back("…");
        break;
      }
    }
    std::string s;
    for (const auto& p : out) s += p;
    return s;
  };
  std::string label = clean(text);
  return label.empty() ? clean(host) : label;
}

}  // namespace roar
