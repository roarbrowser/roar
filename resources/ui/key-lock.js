// Injected by Controller::OnPageStart and OnLoading into pages on a key passthrough origin (key_passthrough.h).
// window.__roarKeyPassthrough === true tells the page Roar gives it ⌘Q, ⌘W, ⌘H and ⌘M while it holds Keyboard
// Lock or asks for them; a 'roar-key-passthrough' event on window follows each change (the settings list can drop
// the site later: Controller then sets it false). This also tells Roar whether the page holds Keyboard Lock: it
// called navigator.keyboard.lock() and is in full screen. CEF can't report the lock itself.
(() => {
  if (window.__roarKeyPassthrough !== true) {
    window.__roarKeyPassthrough = true;
    window.dispatchEvent(new Event('roar-key-passthrough'));
  }
  if (window.__roarKeyLock || !navigator.keyboard || !window.roarQuery) return;
  window.__roarKeyLock = true;
  const kb = navigator.keyboard, lock = kb.lock.bind(kb), unlock = kb.unlock.bind(kb);
  let locked = false, sent = false;  // sent: what Roar last heard; undefined makes the next report go out.
  const report = () => {
    const on = locked && !!document.fullscreenElement;
    if (on === sent) return;
    sent = on;
    window.roarQuery({ request: JSON.stringify({ cmd: 'keys.pass', by: 'lock', on }) });
  };
  kb.lock = function (...keys) {
    const p = lock(...keys);
    p.then(() => { locked = true; report(); }, () => {});
    return p;
  };
  kb.unlock = function () {
    locked = false;
    report();
    return unlock();
  };
  // Leaving full screen ends the lock (Chromium drops it there too); the page locks again on its next full screen.
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) locked = false;
    report();
  });
  // Back from the back/forward cache: Roar dropped this page's state when it was left, so say it again.
  window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    sent = undefined;
    report();
  });
})();
