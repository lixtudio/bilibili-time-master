(function (global) {
  'use strict'

  const SETTINGS_KEY = 'BTM_SETTINGS'
  const DAYS_KEY = 'BTM_DAYS'
  const DEFAULT_DAILY_LIMIT_SEC = 60 * 60
  const MAX_HISTORY_DAYS = 120
  const PBKDF2_ITERATIONS = 150000

  const EXTENSION_TIERS = Object.freeze([
    { id: '1m', label: '1 分钟', addedSec: 60, unlimited: false },
    { id: '5m', label: '5 分钟', addedSec: 300, unlimited: false },
    { id: '15m', label: '15 分钟', addedSec: 900, unlimited: false },
    { id: '1h', label: '1 小时', addedSec: 3600, unlimited: false },
    { id: 'day', label: '当天全天', addedSec: 0, unlimited: true },
  ])

  function pad2(value) {
    return String(value).padStart(2, '0')
  }

  function dateKey(date) {
    const d = date instanceof Date ? date : new Date()
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
  }

  function newDay() {
    return { usedSec: 0, extensions: [], unlimited: false }
  }

  function normalizeDay(day) {
    const source = day && typeof day === 'object' ? day : {}
    return {
      usedSec: Number.isFinite(source.usedSec)
        ? Math.max(0, Math.floor(source.usedSec))
        : 0,
      extensions: Array.isArray(source.extensions) ? source.extensions : [],
      unlimited: source.unlimited === true,
    }
  }

  function defaultSettings() {
    return {
      dailyLimitSec: DEFAULT_DAILY_LIMIT_SEC,
      password: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
  }

  function normalizeSettings(settings) {
    const source = settings && typeof settings === 'object' ? settings : {}
    const limit = Number(source.dailyLimitSec)
    const password =
      source.password &&
      typeof source.password.salt === 'string' &&
      typeof source.password.hash === 'string'
        ? {
            salt: source.password.salt,
            hash: source.password.hash,
            iterations:
              Number.isFinite(source.password.iterations) &&
              source.password.iterations > 0
                ? Math.floor(source.password.iterations)
                : PBKDF2_ITERATIONS,
            createdAt: source.password.createdAt || Date.now(),
          }
        : null

    return {
      dailyLimitSec:
        Number.isFinite(limit) && limit > 0
          ? Math.floor(limit)
          : DEFAULT_DAILY_LIMIT_SEC,
      password,
      createdAt: source.createdAt || Date.now(),
      updatedAt: source.updatedAt || Date.now(),
    }
  }

  async function getSettings() {
    const data = await chrome.storage.local.get(SETTINGS_KEY)
    return normalizeSettings(data[SETTINGS_KEY])
  }

  async function saveSettings(settings) {
    const normalized = normalizeSettings(settings)
    normalized.updatedAt = Date.now()
    await chrome.storage.local.set({ [SETTINGS_KEY]: normalized })
    return normalized
  }

  async function getDays() {
    const data = await chrome.storage.local.get(DAYS_KEY)
    return data[DAYS_KEY] && typeof data[DAYS_KEY] === 'object'
      ? data[DAYS_KEY]
      : {}
  }

  function pruneDays(days, keepKey) {
    const keys = Object.keys(days).sort()
    if (keys.length <= MAX_HISTORY_DAYS) return days

    const keep = new Set(keys.slice(keys.length - MAX_HISTORY_DAYS))
    if (keepKey) keep.add(keepKey)
    for (const key of keys) {
      if (!keep.has(key)) delete days[key]
    }
    return days
  }

  async function saveDays(days, keepKey) {
    const next = days && typeof days === 'object' ? days : {}
    pruneDays(next, keepKey || dateKey())
    await chrome.storage.local.set({ [DAYS_KEY]: next })
    return next
  }

  function extensionTotalSec(day) {
    const normalized = normalizeDay(day)
    return normalized.extensions.reduce(
      (sum, item) => sum + (Number(item && item.addedSec) || 0),
      0,
    )
  }

  function effectiveLimitSec(settings, day) {
    const normalizedDay = normalizeDay(day)
    if (normalizedDay.unlimited) return Infinity
    const normalizedSettings = normalizeSettings(settings)
    return normalizedSettings.dailyLimitSec + extensionTotalSec(normalizedDay)
  }

  function isOverLimit(settings, day, usedSec) {
    const limit = effectiveLimitSec(settings, day)
    if (limit === Infinity) return false
    return Math.max(0, Number(usedSec) || 0) >= limit
  }

  function formatDuration(sec) {
    const total = Math.max(0, Math.floor(Number(sec) || 0))
    const hours = Math.floor(total / 3600)
    const minutes = Math.floor((total % 3600) / 60)
    if (hours > 0) {
      return minutes > 0 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`
    }
    if (minutes > 0) return `${minutes} 分钟`
    return `${total} 秒`
  }

  function formatCompact(sec) {
    const total = Math.max(0, Math.floor(Number(sec) || 0))
    if (total >= 3600) {
      const hours = total / 3600
      return `${hours % 1 === 0 ? hours.toFixed(0) : hours.toFixed(1)}h`
    }
    if (total >= 60) return `${Math.round(total / 60)}m`
    return `${total}s`
  }

  function bytesToBase64(bytes) {
    let binary = ''
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i])
    }
    return btoa(binary)
  }

  function base64ToBytes(value) {
    const binary = atob(value)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  }

  async function deriveHash(password, saltBytes, iterations) {
    const material = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(password),
      'PBKDF2',
      false,
      ['deriveBits'],
    )
    const bits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: saltBytes,
        iterations,
        hash: 'SHA-256',
      },
      material,
      256,
    )
    return new Uint8Array(bits)
  }

  async function createPasswordRecord(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const iterations = PBKDF2_ITERATIONS
    const hash = await deriveHash(password, salt, iterations)
    return {
      salt: bytesToBase64(salt),
      hash: bytesToBase64(hash),
      iterations,
      createdAt: Date.now(),
    }
  }

  async function verifyPassword(password, record) {
    if (
      !password ||
      !record ||
      typeof record.salt !== 'string' ||
      typeof record.hash !== 'string'
    ) {
      return false
    }

    try {
      const salt = base64ToBytes(record.salt)
      const iterations =
        Number.isFinite(record.iterations) && record.iterations > 0
          ? record.iterations
          : PBKDF2_ITERATIONS
      const actual = await deriveHash(password, salt, iterations)
      const expected = base64ToBytes(record.hash)
      if (actual.length !== expected.length) return false

      let diff = 0
      for (let i = 0; i < actual.length; i++) {
        diff |= actual[i] ^ expected[i]
      }
      return diff === 0
    } catch (error) {
      console.error('密码校验失败', error)
      return false
    }
  }

  global.BTM = Object.freeze({
    SETTINGS_KEY,
    DAYS_KEY,
    DEFAULT_DAILY_LIMIT_SEC,
    MAX_HISTORY_DAYS,
    EXTENSION_TIERS,
    dateKey,
    newDay,
    normalizeDay,
    normalizeSettings,
    getSettings,
    saveSettings,
    getDays,
    saveDays,
    pruneDays,
    extensionTotalSec,
    effectiveLimitSec,
    isOverLimit,
    formatDuration,
    formatCompact,
    createPasswordRecord,
    verifyPassword,
  })
})(globalThis)
