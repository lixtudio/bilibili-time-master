(function () {
  'use strict'

  const B = globalThis.BTM

  let settings = null
  let days = {}
  let todayKey = B.dateKey()
  let day = B.newDay()
  let countedSec = 0
  let blocked = false
  let dirty = false
  let flushing = false
  let lastTick = Date.now()
  let lastFlush = Date.now()
  let overlayHost = null
  let overlayRoot = null
  let badgeHost = null
  let badgeText = null
  let pausedVideos = []
  let initialized = false

  function debug(error) {
    console.error('[B站时间管家]', error)
  }

  async function init() {
    try {
      const data = await chrome.storage.local.get([B.SETTINGS_KEY, B.DAYS_KEY])
      settings = B.normalizeSettings(data[B.SETTINGS_KEY])
      days =
        data[B.DAYS_KEY] && typeof data[B.DAYS_KEY] === 'object'
          ? data[B.DAYS_KEY]
          : {}
      todayKey = B.dateKey()
      day = B.normalizeDay(days[todayKey])
      countedSec = day.usedSec
      initialized = true

      ensureBadge()
      refreshBadge()
      checkLimit()

      window.setInterval(tick, 1000)
    } catch (error) {
      debug(error)
    }
  }

  function shouldCount() {
    return (
      initialized &&
      !blocked &&
      document.visibilityState === 'visible' &&
      document.hasFocus()
    )
  }

  function tick() {
    if (!initialized) return

    const now = Date.now()
    const delta = (now - lastTick) / 1000
    lastTick = now

    rolloverIfNeeded()

    if (!shouldCount()) {
      if (dirty && now - lastFlush >= 2000) {
        lastFlush = now
        flush()
      }
      return
    }

    // 浏览器休眠或定时器被挂起后，不把整段时间算进来
    if (delta > 0 && delta <= 2.5) {
      countedSec += delta
      day.usedSec = Math.max(day.usedSec, Math.floor(countedSec))
      dirty = true
    }

    if (B.isOverLimit(settings, day, countedSec)) {
      showBlock()
      if (dirty) {
        lastFlush = now
        flush()
      }
      return
    }

    if (now - lastFlush >= 5000) {
      lastFlush = now
      flush()
    }
    refreshBadge()
  }

  async function flush() {
    if (!dirty || flushing) return

    flushing = true
    const snapshotKey = todayKey
    const snapshotSec = Math.floor(countedSec)

    try {
      const data = await chrome.storage.local.get(B.DAYS_KEY)
      const allDays =
        data[B.DAYS_KEY] && typeof data[B.DAYS_KEY] === 'object'
          ? data[B.DAYS_KEY]
          : {}
      const record = B.normalizeDay(allDays[snapshotKey])
      record.usedSec = Math.max(record.usedSec, snapshotSec)
      allDays[snapshotKey] = record
      B.pruneDays(allDays, snapshotKey)
      await chrome.storage.local.set({ [B.DAYS_KEY]: allDays })

      if (snapshotKey === todayKey) {
        days = allDays
        day = record
        countedSec = Math.max(countedSec, record.usedSec)
        dirty = false
      }
    } catch (error) {
      debug(error)
    } finally {
      flushing = false
    }
  }

  function rolloverIfNeeded() {
    const key = B.dateKey()
    if (key === todayKey) return

    todayKey = key
    day = B.normalizeDay(days[todayKey])
    countedSec = day.usedSec
    dirty = false
    hideBlock()
    refreshBadge()
  }

  function checkLimit() {
    if (!initialized) return
    if (B.isOverLimit(settings, day, countedSec)) {
      showBlock()
    } else {
      hideBlock()
    }
  }

  function ensureBadge() {
    if (badgeHost) return

    const host = document.createElement('div')
    host.id = 'btm-badge-host'
    host.style.cssText =
      'all: initial; position: fixed; left: 16px; bottom: 16px; z-index: 2147483646; pointer-events: none; display: block;'
    const root = host.attachShadow({ mode: 'closed' })
    root.innerHTML = `
      <style>
        .pill {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 7px 11px;
          border: 1px solid rgba(251, 114, 153, .35);
          border-radius: 999px;
          background: rgba(255, 255, 255, .95);
          color: #3b3f46;
          font: 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
          box-shadow: 0 3px 12px rgba(15, 23, 42, .14);
          white-space: nowrap;
        }
        .dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #fb7299;
          box-shadow: 0 0 0 3px rgba(251, 114, 153, .16);
        }
      </style>
      <div class="pill"><span class="dot"></span><span class="text">今日使用时长加载中…</span></div>
    `
    badgeText = root.querySelector('.text')
    ;(document.body || document.documentElement).appendChild(host)
    badgeHost = host
  }

  function refreshBadge() {
    if (!badgeHost || !badgeText) return

    if (blocked) {
      badgeHost.style.display = 'none'
      return
    }
    badgeHost.style.display = 'block'

    let text
    if (day.unlimited) {
      text = `今日已用 ${B.formatDuration(countedSec)} · 今日不限时`
    } else {
      const limit = B.effectiveLimitSec(settings, day)
      const remaining = Math.max(0, limit - countedSec)
      text = `今日已用 ${B.formatDuration(countedSec)} · 剩余 ${B.formatDuration(
        remaining,
      )}`
    }

    if (badgeText.textContent !== text) {
      badgeText.textContent = text
    }
  }

  function ensureOverlay() {
    if (overlayHost) return

    const host = document.createElement('div')
    host.id = 'btm-block-host'
    host.style.cssText =
      'all: initial; position: fixed; inset: 0; z-index: 2147483647; display: block;'
    const root = host.attachShadow({ mode: 'closed' })

    const tierButtons = B.EXTENSION_TIERS.map(
      (tier) =>
        `<button class="tier${
          tier.unlimited ? ' tier-day' : ''
        }" type="button" data-tier="${tier.id}">${tier.label}</button>`,
    ).join('')

    root.innerHTML = `
      <style>
        :host {
          all: initial;
          color-scheme: light;
        }
        * { box-sizing: border-box; }
        [hidden] { display: none !important; }
        .backdrop {
          position: absolute;
          inset: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 24px;
          background:
            radial-gradient(900px 500px at 15% 10%, rgba(251, 114, 153, .28), transparent 60%),
            radial-gradient(700px 500px at 90% 90%, rgba(96, 165, 250, .22), transparent 60%),
            rgba(17, 24, 39, .92);
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
        }
        .card {
          width: min(430px, 100%);
          max-height: calc(100vh - 48px);
          overflow: auto;
          padding: 34px 32px 32px;
          border-radius: 20px;
          background: #ffffff;
          color: #1f2937;
          box-shadow: 0 30px 80px rgba(0, 0, 0, .38);
          text-align: center;
        }
        h1 {
          margin: 0 0 24px;
          font-size: 23px;
          line-height: 1.35;
          font-weight: 800;
          letter-spacing: .2px;
        }
        .step { text-align: left; }
        .row {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        input[type="password"] {
          flex: 1;
          min-width: 0;
          height: 46px;
          padding: 0 14px;
          border: 1px solid #d1d5db;
          border-radius: 12px;
          outline: none;
          background: #f9fafb;
          color: #111827;
          font-family: inherit;
          font-size: 15px;
        }
        input[type="password"]:focus {
          border-color: #fb7299;
          background: #ffffff;
          box-shadow: 0 0 0 3px rgba(251, 114, 153, .15);
        }
        input[type="password"]:disabled {
          background: #f3f4f6;
          color: #9ca3af;
          cursor: default;
        }
        input.invalid {
          border-color: #ef4444;
          background: #ffffff;
          box-shadow: 0 0 0 3px rgba(239, 68, 68, .15);
          animation: shake .3s ease;
        }
        @keyframes shake {
          0%, 100% { transform: translateX(0); }
          25% { transform: translateX(-5px); }
          50% { transform: translateX(5px); }
          75% { transform: translateX(-3px); }
        }
        .primary {
          flex: 0 0 46px;
          width: 46px;
          height: 46px;
          padding: 0;
          border: 0;
          border-radius: 12px;
          background: #fb7299;
          color: #ffffff;
          font-family: inherit;
          font-size: 20px;
          font-weight: 700;
          cursor: pointer;
        }
        .primary:hover { background: #e95f87; }
        .primary:disabled { opacity: .55; cursor: default; }
        .error {
          min-height: 18px;
          margin: 8px 0 0;
          color: #dc2626;
          font-size: 12px;
        }
        .error:empty { display: none; }
        .tiers {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 10px;
          margin-top: 4px;
        }
        .tier {
          min-height: 48px;
          padding: 10px 12px;
          border: 1px solid #f3c3d0;
          border-radius: 12px;
          background: #fff7fa;
          color: #be3455;
          font-size: 15px;
          font-weight: 700;
          cursor: pointer;
          transition: transform .08s ease, background .15s ease;
        }
        .tier:hover { background: #ffeaf1; }
        .tier:active { transform: scale(.98); }
        .tier:disabled { opacity: .55; cursor: default; }
        .tier-day {
          grid-column: 1 / -1;
          border-color: #c7d2fe;
          background: #eef2ff;
          color: #4338ca;
        }
        .tier-day:hover { background: #e0e7ff; }
      </style>
      <div class="backdrop">
        <div class="card" role="dialog" aria-modal="true" aria-label="今日B站时间已用完">
          <h1>今日B站时间已用完</h1>

          <div class="step" id="btm-password-step">
            <div class="row">
              <input id="btm-password" type="password" autocomplete="current-password" placeholder="密码">
              <button id="btm-verify" class="primary" type="button" aria-label="验证" title="验证">→</button>
            </div>
          </div>

          <div class="step" id="btm-tier-step" hidden>
            <div class="tiers">${tierButtons}</div>
            <p class="error" id="btm-tier-error"></p>
          </div>
        </div>
      </div>
    `

    const passwordInput = root.querySelector('#btm-password')
    const verifyButton = root.querySelector('#btm-verify')

    verifyButton.addEventListener('click', onVerify)
    passwordInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault()
        onVerify()
      }
    })
    passwordInput.addEventListener('input', function () {
      passwordInput.classList.remove('invalid')
    })

    root.querySelectorAll('[data-tier]').forEach(function (button) {
      button.addEventListener('click', function () {
        applyTier(button.getAttribute('data-tier'))
      })
    })

    document.documentElement.appendChild(host)
    overlayHost = host
    overlayRoot = root
  }

  function showBlock() {
    if (blocked || !initialized) return

    blocked = true
    refreshBadge()
    pauseAllVideos()
    exitFullscreenIfNeeded()
    ensureOverlay()

    const passwordStep = overlayRoot.querySelector('#btm-password-step')
    const tierStep = overlayRoot.querySelector('#btm-tier-step')
    const tierError = overlayRoot.querySelector('#btm-tier-error')
    const passwordInput = overlayRoot.querySelector('#btm-password')
    const verifyButton = overlayRoot.querySelector('#btm-verify')
    const hasPassword = !!(settings && settings.password)

    passwordStep.hidden = false
    tierStep.hidden = true
    tierError.textContent = ''
    passwordInput.value = ''
    passwordInput.classList.remove('invalid')
    passwordInput.disabled = !hasPassword
    passwordInput.placeholder = hasPassword ? '密码' : '请先在扩展中设置密码'
    verifyButton.hidden = !hasPassword
    verifyButton.disabled = !hasPassword

    if (hasPassword) {
      window.setTimeout(function () {
        try {
          passwordInput.focus()
        } catch (focusError) {
          debug(focusError)
        }
      }, 60)
    }
  }

  function hideBlock() {
    if (!blocked && !overlayHost) return

    blocked = false
    if (overlayHost) {
      overlayHost.remove()
      overlayHost = null
      overlayRoot = null
    }
    resumeVideos()
    lastTick = Date.now()
    refreshBadge()
  }

  function markInvalid(input) {
    input.classList.remove('invalid')
    // 强制回流，让抖动动画可以重复播放
    void input.offsetWidth
    input.classList.add('invalid')
    input.focus()
  }

  async function onVerify() {
    if (!overlayRoot || !settings || !settings.password) return

    const input = overlayRoot.querySelector('#btm-password')
    const button = overlayRoot.querySelector('#btm-verify')
    const value = input.value

    if (!value) {
      markInvalid(input)
      return
    }

    button.disabled = true
    input.classList.remove('invalid')

    try {
      const ok = await B.verifyPassword(value, settings.password)
      if (!ok) {
        input.value = ''
        markInvalid(input)
        return
      }

      overlayRoot.querySelector('#btm-password-step').hidden = true
      overlayRoot.querySelector('#btm-tier-step').hidden = false
      const firstTier = overlayRoot.querySelector('[data-tier]')
      if (firstTier) firstTier.focus()
    } catch (verifyError) {
      debug(verifyError)
      markInvalid(input)
    } finally {
      button.disabled = false
    }
  }

  async function applyTier(tierId) {
    if (!overlayRoot) return

    const tier = B.EXTENSION_TIERS.find((item) => item.id === tierId)
    if (!tier) return

    const buttons = overlayRoot.querySelectorAll('[data-tier]')
    const error = overlayRoot.querySelector('#btm-tier-error')
    buttons.forEach(function (button) {
      button.disabled = true
    })
    error.textContent = ''

    try {
      const data = await chrome.storage.local.get([
        B.SETTINGS_KEY,
        B.DAYS_KEY,
      ])
      settings = B.normalizeSettings(data[B.SETTINGS_KEY])
      const allDays =
        data[B.DAYS_KEY] && typeof data[B.DAYS_KEY] === 'object'
          ? data[B.DAYS_KEY]
          : {}
      const record = B.normalizeDay(allDays[todayKey])
      record.usedSec = Math.max(record.usedSec, Math.floor(countedSec))
      record.extensions = Array.isArray(record.extensions)
        ? record.extensions
        : []

      if (tier.unlimited) {
        record.unlimited = true
      }
      record.extensions.push({
        id: tier.id,
        label: tier.label,
        addedSec: tier.addedSec,
        at: Date.now(),
      })

      allDays[todayKey] = record
      B.pruneDays(allDays, todayKey)
      await chrome.storage.local.set({ [B.DAYS_KEY]: allDays })

      days = allDays
      day = record
      countedSec = Math.max(countedSec, record.usedSec)
      dirty = false

      if (B.isOverLimit(settings, day, countedSec)) {
        error.textContent = '当前额度仍不足，请选择更长的档位'
        buttons.forEach(function (button) {
          button.disabled = false
        })
        return
      }

      hideBlock()
    } catch (tierError) {
      debug(tierError)
      error.textContent = '延长失败，请重试'
      buttons.forEach(function (button) {
        button.disabled = false
      })
    }
  }

  function pauseAllVideos() {
    pausedVideos = []
    document.querySelectorAll('video').forEach(function (video) {
      try {
        if (!video.paused && !video.ended) {
          video.pause()
          pausedVideos.push(video)
        }
      } catch (error) {
        debug(error)
      }
    })
  }

  function resumeVideos() {
    const videos = pausedVideos
    pausedVideos = []
    videos.forEach(function (video) {
      if (!video.isConnected) return
      try {
        const promise = video.play()
        if (promise && typeof promise.catch === 'function') {
          promise.catch(function () {})
        }
      } catch (error) {
        debug(error)
      }
    })
  }

  function exitFullscreenIfNeeded() {
    if (!document.fullscreenElement) return
    try {
      const promise = document.exitFullscreen()
      if (promise && typeof promise.catch === 'function') {
        promise.catch(function () {})
      }
    } catch (error) {
      debug(error)
    }
  }

  async function reloadFromStorage() {
    try {
      const data = await chrome.storage.local.get([B.SETTINGS_KEY, B.DAYS_KEY])
      settings = B.normalizeSettings(data[B.SETTINGS_KEY])
      days =
        data[B.DAYS_KEY] && typeof data[B.DAYS_KEY] === 'object'
          ? data[B.DAYS_KEY]
          : {}

      const key = B.dateKey()
      if (key !== todayKey) {
        todayKey = key
        countedSec = 0
        dirty = false
        hideBlock()
      }

      const stored = B.normalizeDay(days[todayKey])
      day = stored
      countedSec = Math.max(countedSec, stored.usedSec)
      checkLimit()
      refreshBadge()
    } catch (error) {
      debug(error)
    }
  }

  chrome.storage.onChanged.addListener(function (changes, areaName) {
    if (areaName !== 'local') return

    if (changes[B.SETTINGS_KEY]) {
      settings = B.normalizeSettings(changes[B.SETTINGS_KEY].newValue)
    }

    if (changes[B.DAYS_KEY]) {
      const newValue = changes[B.DAYS_KEY].newValue
      if (!newValue || typeof newValue !== 'object') {
        days = {}
        day = B.newDay()
        countedSec = 0
        dirty = false
        hideBlock()
        refreshBadge()
        return
      }

      days = newValue
      const latest = B.normalizeDay(days[todayKey])
      latest.usedSec = Math.max(latest.usedSec, Math.floor(countedSec))
      day = latest
      countedSec = Math.max(countedSec, latest.usedSec)
    }

    rolloverIfNeeded()
    checkLimit()
    refreshBadge()
  })

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') {
      if (dirty) flush()
      return
    }
    lastTick = Date.now()
    reloadFromStorage()
  })

  window.addEventListener('blur', function () {
    if (dirty) flush()
  })

  window.addEventListener('focus', function () {
    lastTick = Date.now()
    reloadFromStorage()
  })

  window.addEventListener('pagehide', function () {
    if (dirty) flush()
  })

  document.addEventListener('fullscreenchange', function () {
    if (blocked && document.fullscreenElement) {
      exitFullscreenIfNeeded()
    }
  })

  window.addEventListener(
    'keydown',
    function (event) {
      if (!blocked) return
      const path =
        typeof event.composedPath === 'function' ? event.composedPath() : []
      if (
        overlayHost &&
        (path.indexOf(overlayHost) !== -1 || event.target === overlayHost)
      ) {
        return
      }

      const blockedKeys = [
        ' ',
        'ArrowUp',
        'ArrowDown',
        'ArrowLeft',
        'ArrowRight',
        'k',
        'j',
        'l',
      ]
      if (blockedKeys.indexOf(event.key) !== -1) {
        event.preventDefault()
        event.stopPropagation()
      }
    },
    true,
  )

  init()
})()
