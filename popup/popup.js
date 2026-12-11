(function () {
  'use strict'

  const B = window.BTM

  let settings = B.normalizeSettings(null)
  let days = {}
  let resetArmed = false
  let resetTimer = null

  function $(id) {
    return document.getElementById(id)
  }

  function makeElement(tag, className, text) {
    const element = document.createElement(tag)
    if (className) element.className = className
    if (text !== undefined) element.textContent = text
    return element
  }

  function setMessage(id, text, isError) {
    const element = $(id)
    element.textContent = text || ''
    element.classList.toggle('error', Boolean(isError))
  }

  function validMinutes(value) {
    return Number.isFinite(value) && value >= 1 && value <= 1440
  }

  function currentDay() {
    const key = B.dateKey()
    return { key, day: B.normalizeDay(days[key]) }
  }

  async function load() {
    try {
      const data = await chrome.storage.local.get([
        B.SETTINGS_KEY,
        B.DAYS_KEY,
      ])
      settings = B.normalizeSettings(data[B.SETTINGS_KEY])
      days =
        data[B.DAYS_KEY] && typeof data[B.DAYS_KEY] === 'object'
          ? data[B.DAYS_KEY]
          : {}
      render()
    } catch (error) {
      console.error('[B站时间管家]', error)
    }
  }

  function render() {
    const { day } = currentDay()
    const used = day.usedSec
    const unlimited = day.unlimited
    const limit = B.effectiveLimitSec(settings, day)
    const hasPassword = Boolean(settings.password)

    $('used-value').textContent = B.formatDuration(used)
    $('limit-value').textContent = unlimited
      ? '不限时'
      : B.formatDuration(limit)
    $('remaining-value').textContent = unlimited
      ? '—'
      : B.formatDuration(Math.max(0, limit - used))

    const progress = $('progress-bar')
    progress.classList.remove('warn', 'unlimited')
    let percent = 0
    if (unlimited) {
      percent = 100
      progress.classList.add('unlimited')
    } else if (limit > 0) {
      percent = Math.min(100, (used / limit) * 100)
      if (used >= limit) progress.classList.add('warn')
    }
    progress.style.width = `${percent}%`

    const status = $('status-pill')
    status.classList.remove('warn', 'ok')
    if (!hasPassword) {
      status.textContent = '未设置密码'
      status.classList.add('warn')
    } else if (unlimited) {
      status.textContent = '今日不限时'
      status.classList.add('ok')
    } else if (used >= limit) {
      status.textContent = '已达限额'
      status.classList.add('warn')
    } else {
      status.textContent = '保护中'
    }

    $('setup-card').hidden = hasPassword
    $('limit-card').hidden = !hasPassword
    $('password-card').hidden = !hasPassword

    const limitMinutes = Math.max(1, Math.round(settings.dailyLimitSec / 60))
    if (document.activeElement !== $('limit-minutes')) {
      $('limit-minutes').value = limitMinutes
    }
    if (document.activeElement !== $('setup-limit')) {
      $('setup-limit').value = limitMinutes
    }

    renderExtensions(day)
    renderChart()
  }

  function renderExtensions(day) {
    const list = $('extension-list')
    list.textContent = ''

    const extensions = Array.isArray(day.extensions) ? day.extensions : []
    if (!extensions.length) {
      list.appendChild(
        makeElement('li', 'empty', '今天还没有延长记录'),
      )
      return
    }

    extensions.forEach(function (item) {
      const row = makeElement('li')
      const labelText =
        item.id === 'day'
          ? '延长至当天全天'
          : `延长 ${item.label || B.formatDuration(item.addedSec || 0)}`
      const label = makeElement('span', '', labelText)
      const time = makeElement('span', 'time')
      if (item.at) {
        time.textContent = new Date(item.at).toLocaleTimeString('zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
        })
      }
      row.appendChild(label)
      row.appendChild(time)
      list.appendChild(row)
    })
  }

  function renderChart() {
    const chart = $('chart')
    chart.textContent = ''

    const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
    const now = new Date()
    const dates = []
    for (let i = 6; i >= 0; i--) {
      const date = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - i,
      )
      dates.push({ key: B.dateKey(date), date })
    }

    const values = dates.map(function (item) {
      return B.normalizeDay(days[item.key]).usedSec
    })
    const maxValue = Math.max(
      60,
      settings.dailyLimitSec,
      ...values,
    )

    dates.forEach(function (item, index) {
      const value = values[index]
      const column = makeElement('div', 'chart-col')
      column.title = `${item.date.getMonth() + 1}月${item.date.getDate()}日：${B.formatDuration(
        value,
      )}`

      const valueElement = makeElement(
        'div',
        'chart-value',
        value > 0 ? B.formatCompact(value) : '',
      )
      const barWrap = makeElement('div', 'chart-bar-wrap')
      const bar = makeElement('div', 'chart-bar')
      const percent = maxValue > 0 ? (value / maxValue) * 100 : 0
      bar.style.height = `${percent}%`

      const label = makeElement('div', 'chart-label')
      const isToday = index === dates.length - 1
      if (isToday) {
        bar.classList.add('today')
        label.classList.add('today')
        label.textContent = '今天'
      } else {
        label.textContent = weekdays[item.date.getDay()]
      }

      barWrap.appendChild(bar)
      column.appendChild(valueElement)
      column.appendChild(barWrap)
      column.appendChild(label)
      chart.appendChild(column)
    })
  }

  async function saveSetup() {
    const password = $('setup-password').value
    const confirm = $('setup-password-confirm').value
    const minutes = Number($('setup-limit').value)
    const button = $('setup-save')

    if (password.length < 4) {
      setMessage('setup-message', '密码至少 4 位', true)
      return
    }
    if (password !== confirm) {
      setMessage('setup-message', '两次输入的密码不一致', true)
      return
    }
    if (!validMinutes(minutes)) {
      setMessage('setup-message', '每日限额请输入 1–1440 分钟', true)
      return
    }

    button.disabled = true
    setMessage('setup-message', '')

    try {
      const passwordRecord = await B.createPasswordRecord(password)
      settings = await B.saveSettings({
        ...settings,
        dailyLimitSec: Math.round(minutes * 60),
        password: passwordRecord,
      })
      $('setup-password').value = ''
      $('setup-password-confirm').value = ''
      await load()
      setMessage('limit-message', '设置完成，已开始保护')
    } catch (error) {
      console.error('[B站时间管家]', error)
      setMessage('setup-message', '设置失败，请重试', true)
    } finally {
      button.disabled = false
    }
  }

  async function saveLimit() {
    const minutes = Number($('limit-minutes').value)
    const password = $('limit-password').value
    const button = $('limit-save')

    if (!validMinutes(minutes)) {
      setMessage('limit-message', '每日限额请输入 1–1440 分钟', true)
      return
    }
    if (!settings.password) {
      setMessage('limit-message', '请先设置管理密码', true)
      return
    }
    if (!password) {
      setMessage('limit-message', '请输入管理密码', true)
      return
    }

    button.disabled = true
    setMessage('limit-message', '')

    try {
      const ok = await B.verifyPassword(password, settings.password)
      if (!ok) {
        setMessage('limit-message', '密码不正确', true)
        return
      }

      settings = await B.saveSettings({
        ...settings,
        dailyLimitSec: Math.round(minutes * 60),
      })
      $('limit-password').value = ''
      setMessage('limit-message', '已保存')
      render()
    } catch (error) {
      console.error('[B站时间管家]', error)
      setMessage('limit-message', '保存失败，请重试', true)
    } finally {
      button.disabled = false
    }
  }

  async function changePassword() {
    const oldPassword = $('old-password').value
    const newPassword = $('new-password').value
    const confirm = $('new-password-confirm').value
    const button = $('password-save')

    if (!settings.password) return
    if (!oldPassword) {
      setMessage('password-message', '请输入当前密码', true)
      return
    }
    if (newPassword.length < 4) {
      setMessage('password-message', '新密码至少 4 位', true)
      return
    }
    if (newPassword !== confirm) {
      setMessage('password-message', '两次输入的新密码不一致', true)
      return
    }

    button.disabled = true
    setMessage('password-message', '')

    try {
      const ok = await B.verifyPassword(oldPassword, settings.password)
      if (!ok) {
        setMessage('password-message', '当前密码不正确', true)
        return
      }

      const passwordRecord = await B.createPasswordRecord(newPassword)
      settings = await B.saveSettings({
        ...settings,
        password: passwordRecord,
      })
      $('old-password').value = ''
      $('new-password').value = ''
      $('new-password-confirm').value = ''
      setMessage('password-message', '密码已修改')
    } catch (error) {
      console.error('[B站时间管家]', error)
      setMessage('password-message', '修改失败，请重试', true)
    } finally {
      button.disabled = false
    }
  }

  async function resetAll() {
    const button = $('reset-data')

    if (!resetArmed) {
      resetArmed = true
      button.textContent = '再次点击确认清空'
      button.classList.add('armed')
      setMessage(
        'reset-message',
        '再次点击将清空密码、限额和全部使用记录，且无法撤销。',
      )
      window.clearTimeout(resetTimer)
      resetTimer = window.setTimeout(function () {
        resetArmed = false
        button.textContent = '清空全部数据'
        button.classList.remove('armed')
        setMessage('reset-message', '')
      }, 5000)
      return
    }

    window.clearTimeout(resetTimer)
    resetArmed = false
    button.textContent = '清空全部数据'
    button.classList.remove('armed')
    button.disabled = true
    setMessage('reset-message', '')

    try {
      await chrome.storage.local.remove([B.SETTINGS_KEY, B.DAYS_KEY])
      settings = B.normalizeSettings(null)
      days = {}
      ;['limit-password', 'old-password', 'new-password', 'new-password-confirm'].forEach(
        function (id) {
          $(id).value = ''
        },
      )
      render()
      setMessage('setup-message', '数据已清空，请重新设置管理密码')
    } catch (error) {
      console.error('[B站时间管家]', error)
      setMessage('reset-message', '清空失败，请重试', true)
    } finally {
      button.disabled = false
    }
  }

  function bindEnter(ids, handler) {
    ids.forEach(function (id) {
      $(id).addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault()
          handler()
        }
      })
    })
  }

  $('setup-save').addEventListener('click', saveSetup)
  $('limit-save').addEventListener('click', saveLimit)
  $('password-save').addEventListener('click', changePassword)
  $('reset-data').addEventListener('click', resetAll)

  bindEnter(
    ['setup-password', 'setup-password-confirm', 'setup-limit'],
    saveSetup,
  )
  bindEnter(['limit-password'], saveLimit)
  bindEnter(
    ['old-password', 'new-password', 'new-password-confirm'],
    changePassword,
  )

  chrome.storage.onChanged.addListener(function (changes, areaName) {
    if (areaName !== 'local') return
    if (changes[B.SETTINGS_KEY] || changes[B.DAYS_KEY]) {
      load()
    }
  })

  load()
})()
