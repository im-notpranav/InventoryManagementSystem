import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

// Hand over from the static boot splash in index.html once both are true:
// 1. The logo's opening has played once: the gear has swung in, the arrow has
//    swept up and the pulse ring has fired (58% of the 1.6 s loop, ~0.93 s after
//    the splash appeared). It then fades out on the finished logo, during the
//    loop's hold, while the page content rises into place underneath.
// 2. The app has real content on screen: React has rendered and no app loader
//    (auth check, lazy page chunk, marked data-app-loader) is showing. That keeps
//    first load to a single loader, not splash -> blank -> smaller loader -> page.
// After the opening, nothing waits on the animation.
const SPLASH_LOOP_MS = 1600 // the mlrit-loop-* duration in index.html
const SPLASH_INTRO_MS = SPLASH_LOOP_MS * 0.58 // gear settled, arrow drawn, ring at its peak
const SPLASH_MAX_MS = 6000 // never hold the splash longer than this
const SPLASH_FADE_MS = 340 // matches the #boot-splash transition in index.html
const PAGE_ENTER_MS = 600 // matches boot-page-in in index.html

const splash = document.getElementById('boot-splash')
const root = document.getElementById('root')
if (splash && root) {
  // The splash's start time on the document timeline (same clock as performance.now()).
  // In-app loaders sync to it (LogoLoader in components/brand/Brand.jsx).
  const loop = splash.getAnimations?.({ subtree: true }).find((a) => String(a.animationName).startsWith('mlrit-loop'))
  // startTime is still null if the splash hasn't drawn its first frame yet (fast,
  // cached load): it starts now, at currentTime 0.
  const epoch = loop ? (loop.startTime ?? performance.now() - (Number(loop.currentTime) || 0)) : null
  window.__mlritLoaderEpoch = epoch ?? 0
  // No running animation (reduced motion): no opening to wait for.
  const introEndsAt = epoch == null ? 0 : epoch + SPLASH_INTRO_MS

  let done = false
  const ready = () => root.firstElementChild && !root.querySelector('[data-app-loader]')
  const hide = () => {
    if (done) return
    done = true
    observer.disconnect()
    clearTimeout(cap)
    splash.classList.add('is-done')
    const html = document.documentElement
    html.classList.add('boot-entering')
    setTimeout(() => splash.remove(), SPLASH_FADE_MS + 40)
    setTimeout(() => html.classList.remove('boot-entering'), PAGE_ENTER_MS + 40)
  }
  const check = () => {
    if (done || !ready()) return
    const go = () => ready() && hide()
    const introLeft = introEndsAt - performance.now()
    if (introLeft > 0) {
      setTimeout(go, introLeft)
      return
    }
    // Let the browser paint the page under the splash first. setTimeout backs up
    // rAF, which never fires in a background tab.
    requestAnimationFrame(go)
    setTimeout(go, 50)
  }
  const observer = new MutationObserver(check)
  observer.observe(root, { childList: true, subtree: true })
  const cap = setTimeout(hide, SPLASH_MAX_MS)
}
