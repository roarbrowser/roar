// The page's scripts, in files so the CSP needs no 'unsafe-inline': index.html keeps one inline script,
// the saved-theme check that must run before the first paint, and it carries the policy's nonce.
// This file is loaded with defer, so it runs once the HTML is parsed.

// OS-aware download button. Mac (Apple Silicon) is the default, also when the API is unreachable;
// Intel Macs get the last Intel build (1.7.3); Windows gets the x64 installer, labelled as an unsigned preview.
(async () => {
  const btn = document.getElementById('dl'), note = document.getElementById('dl-note'), more = document.getElementById('dl-more');
  const REL = 'https://github.com/roarbrowser/roar/releases';
  const INTEL = { url: `${REL}/download/v1.7.3/Roar-1.7.3-intel.dmg`, version: '1.7.3' };
  const win = /Windows/.test(navigator.userAgent);
  let intel = false;  // Safari hides the chip; most Macs sold since 2021 are Apple Silicon.
  if (!win) try {
    const h = await navigator.userAgentData?.getHighEntropyValues(['architecture']);
    if (h?.architecture) intel = h.architecture === 'x86';
    else {
      const gl = document.createElement('canvas').getContext('webgl');
      const r = gl && gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
      intel = /intel|amd|radeon/i.test(r || '') && !/apple m\d/i.test(r || '');
    }
  } catch {}
  const mb = (a) => `${Math.round(a.size / 1048576)} MB`;
  const ver = (r) => r.tag_name.replace(/^v/, '');
  // Stable releases only; Windows files can land hours after the Mac ones, so each comes from the newest release that has it.
  const rels = await fetch('https://api.github.com/repos/roarbrowser/roar/releases?per_page=10').then((r) => r.ok ? r.json() : []).catch(() => []);
  const find = (re) => {
    for (const r of Array.isArray(rels) ? rels : []) {
      if (r.draft || r.prerelease) continue;
      const a = (r.assets || []).find((x) => re.test(x.name));
      if (a) return { url: a.browser_download_url, version: ver(r), size: mb(a) };
    }
  };
  const mac = find(/^Roar-[\d.]+\.dmg$/), winSetup = find(/windows-x64-setup\.exe$/), winZip = find(/windows-x64\.zip$/);
  const link = (href, text) => `<a href="${href}">${text}</a>`;
  if (win) {
    btn.textContent = 'Download for Windows (unsigned preview)';
    btn.href = winSetup?.url || `${REL}/latest`;
    note.innerHTML = `${winSetup ? `Version ${winSetup.version} · ${winSetup.size} · ` : ''}Windows x64. <strong>Unsigned preview:</strong> it isn't code-signed yet, so SmartScreen warns first (More info, then Run anyway). Agents can't be kept out of single spaces on Windows yet.`;
    more.innerHTML = `Other downloads: ${[winZip && link(winZip.url, 'Portable zip (Windows)'), mac && link(mac.url, 'Mac (Apple Silicon)'), link(`${REL}/latest`, 'All files')].filter(Boolean).join(' · ')}`;
  } else if (intel) {
    btn.textContent = 'Download for Intel Mac (1.7.3)';
    btn.href = INTEL.url;
    note.innerHTML = `Intel builds stopped at 1.7.3, so this is the last one and it gets no newer features. Needs macOS 13 or later.`;
    more.innerHTML = `Other downloads: ${[mac && link(mac.url, `Mac (Apple Silicon), ${mac.version}`), winSetup && link(winSetup.url, 'Windows (unsigned preview)'), link(`${REL}/latest`, 'All files')].filter(Boolean).join(' · ')}`;
  } else {
    if (mac) { btn.href = mac.url; note.innerHTML = `Version ${mac.version} · ${mac.size} · Apple Silicon, macOS 13 or later · signed and notarized.`; }
    more.innerHTML = `Other downloads: ${[link(INTEL.url, 'Intel Mac (1.7.3, the last Intel build)'), winSetup && link(winSetup.url, 'Windows (unsigned preview)'), link(`${REL}/latest`, 'All files')].filter(Boolean).join(' · ')}`;
  }
})();

document.getElementById('copy').addEventListener('click', async (e) => {
  try { await navigator.clipboard.writeText(document.getElementById('starter').textContent); e.target.textContent = 'Copied' }
  catch { e.target.textContent = 'Select and copy' }
  setTimeout(() => { e.target.textContent = 'Copy' }, 1600)
});

// The hero recording is decorative motion: respect reduced motion by showing its poster frame.
(() => { const v = document.getElementById('hero-video'); if (matchMedia('(prefers-reduced-motion: reduce)').matches) { v.removeAttribute('autoplay'); v.pause(); v.controls = true; } })();

// Star count is a nicety: on any API failure (rate limit, offline) the badge keeps "Star on GitHub".
fetch('https://api.github.com/repos/roarbrowser/roar').then(r => r.ok ? r.json() : null).then(d => {
  if (d && Number.isFinite(d.stargazers_count)) document.querySelector('.stars span').textContent = `★ ${d.stargazers_count.toLocaleString('en-US')}`
}).catch(() => {});

(() => {
  const b = document.querySelector('.theme'), root = document.documentElement
  const isDark = () => (root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark'
  const label = () => b.setAttribute('aria-label', isDark() ? 'Switch to light mode' : 'Switch to dark mode')
  label()
  b.addEventListener('click', () => {
    root.dataset.theme = isDark() ? 'light' : 'dark'
    try { localStorage.setItem('theme', root.dataset.theme) } catch {}
    label()
  })
})()
