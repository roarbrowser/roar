// Anonymous, cookieless analytics (Aptabase): a pageview plus download and GitHub clicks.
import { init, trackEvent } from 'https://cdn.jsdelivr.net/npm/@aptabase/web@0.5.0/+esm'
init('A-US-0940611895')
trackEvent('pageview', { path: location.pathname })
document.addEventListener('click', (e) => {
  const h = e.target.closest('a')?.href || ''
  const ev = /windows/i.test(h) ? 'download_windows' : /-intel\.dmg$/.test(h) ? 'download_intel'
    : /\.dmg$|\/releases/.test(h) ? 'download_mac' : /github\.com\/roarbrowser\/roar\/?$/.test(h) ? 'github_click' : ''
  if (ev) trackEvent(ev)
})
