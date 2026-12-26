import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import z from '@deepseek-ai/schemastery'

// #region contact config (unchanged from the shipped package)
/** Public contact options shared by Host and Client. */
const ContactConfigFields = {
  contactFormUrl: z.string().pattern(/^https:\/\/[^/\s]+\//).default('https://trtgsjkv6r.feishu.cn/share/base/form/shrcnlCoGElW7MQznGy9r3YYXcg?hide_uid=1&hide_device_info=1&hide_harness_version=1'),
  contactSource: z.string().default(''),
}
z.object(ContactConfigFields)
/** Bootstrap key containing no account credentials. */
const CONTACT_CONFIG_GLOBAL = '__DSH_CONTACT_CONFIG__'
// #endregion

// #region onboarding settings (unchanged from the shipped package)
const OnboardingSettingsFields = {
  version: z.const(1).default(1),
  step: z.union(['welcome', 'credit', 'purpose', 'process', 'done']).default('welcome'),
  purpose: z.union(['office', 'development', 'both', z.const(null)]),
  process: z.union(['compact', 'standard', 'detailed', z.const(null)]),
  completion: z.union(['completed', 'skipped', 'api-key', z.const(null)]),
  usage: z.union(['compact', 'detailed']).default('compact'),
  developerTools: z.boolean().default(false),
}
z.object(OnboardingSettingsFields)
const Config = z.object({
  contactFormUrl: ContactConfigFields.contactFormUrl,
  contactSource: ContactConfigFields.contactSource,
  version: OnboardingSettingsFields.version.volatile(),
  step: OnboardingSettingsFields.step.volatile(),
  purpose: OnboardingSettingsFields.purpose.volatile(),
  process: OnboardingSettingsFields.process.volatile(),
  completion: OnboardingSettingsFields.completion.volatile(),
  usage: OnboardingSettingsFields.usage.volatile(),
  developerTools: OnboardingSettingsFields.developerTools.volatile(),
})
// #endregion

// #region per-provider balance probes
/** Exact route on the shared API channel the account settings client calls. */
const ROUTE_PATH = '/api/dsh-account-balance-rows/balances'
/** Exact route answering which model ids one provider currently offers. */
const MODELS_ROUTE = '/api/dsh-account-balance-rows/models'
/** Exact route that relays a profile picture so the page loads it same-origin. */
const AVATAR_ROUTE = '/api/dsh-account-balance-rows/avatar'
/** Picture hosts this relay accepts; anything else is refused. */
const AVATAR_HOSTS = ['thirdwx.qlogo.cn', 'wx.qlogo.cn', 'qlogo.cn', 'deepseek.com']
/** How long one provider answer stays fresh, in milliseconds. */
const CACHE_TTL_MS = 300_000
/** Per-request network budget, in milliseconds. */
const REQUEST_TIMEOUT_MS = 12_000
/** Answers kept by provider route; rewritten on the next refresh. */
const cache = new Map()

/** Local overrides: `%DSH_HOME%/dsh-account-balance-rows.json`. */
function configPath() {
  const home = process.env.DSH_HOME ?? path.join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.dsh')
  return path.join(home, 'dsh-account-balance-rows.json')
}

function readConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath(), 'utf8').replace(/^\uFEFF/, ''))
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** Read one credential value by its reference; absent when the reference is unset. */
async function secret(ctx, ref) {
  try {
    const resolved = await ctx.credentials.resolve(ref)
    return typeof resolved?.value === 'string' && resolved.value.length > 0 ? resolved.value : undefined
  } catch {
    return undefined
  }
}

/** Pick a dotted path out of a parsed JSON body. */
function pick(body, dotted) {
  let value = body
  for (const key of String(dotted).split('.')) {
    if (value === null || typeof value !== 'object') return undefined
    value = Array.isArray(value) && /^\d+$/.test(key) ? value[Number(key)] : value[key]
  }
  return value
}

function ok(amount, currency) {
  const numeric = Number(amount)
  if (!Number.isFinite(numeric)) return undefined
  return { status: 'ok', amount: numeric, currency: currency ?? 'CNY' }
}

/**
 * WorkBuddy credits → CNY. WorkBuddy publishes no single official rate; its
 * add-on pack is the listed price (1,000 credits = ¥50 → ¥0.05 per credit), so
 * that is the default. Override with `workbuddy.creditCnyPer1000` in
 * `%DSH_HOME%/dsh-account-balance-rows.json` (e.g. 24.75 for the standard
 * subscription, where ¥99 / 4,000 credits).
 */
const WORKBUDDY_CREDIT_CNY_PER_1000 = 50
function round2(value) {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0
}

async function getJson(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.json()
}

/** Balance endpoints that answer to an API key alone. */
const API_PROBES = {
  'deepseek-official': {
    keyRef: 'DEEPSEEK_API_KEY',
    async run(secret) {
      const body = await getJson('https://api.deepseek.com/user/balance', { authorization: `Bearer ${secret}` })
      const info = Array.isArray(body?.balance_infos) ? body.balance_infos[0] : undefined
      return info === undefined ? undefined : ok(info.total_balance, String(info.currency ?? 'CNY').toUpperCase())
    },
  },
  deepseek: {
    keyRef: 'DEEPSEEK_API_KEY',
    async run(secret) {
      const body = await getJson('https://api.deepseek.com/user/balance', { authorization: `Bearer ${secret}` })
      const info = Array.isArray(body?.balance_infos) ? body.balance_infos[0] : undefined
      return info === undefined ? undefined : ok(info.total_balance, String(info.currency ?? 'CNY').toUpperCase())
    },
  },
  openrouter: {
    keyRef: 'OPENROUTER_API_KEY',
    async run(secret) {
      const body = await getJson('https://openrouter.ai/api/v1/credits', { authorization: `Bearer ${secret}` })
      const credits = Number(body?.data?.total_credits)
      const usage = Number(body?.data?.total_usage)
      if (!Number.isFinite(credits) || !Number.isFinite(usage)) return undefined
      return ok(credits - usage, 'USD')
    },
  },
  siliconflow: {
    keyRef: 'SILICONFLOW_API_KEY',
    async run(secret) {
      const body = await getJson('https://api.siliconflow.cn/v1/user/info', { authorization: `Bearer ${secret}` })
      return ok(body?.data?.totalBalance ?? body?.data?.balance, 'CNY')
    },
  },
  moonshot: {
    keyRef: 'MOONSHOT_API_KEY',
    async run(secret) {
      const body = await getJson('https://api.moonshot.cn/v1/users/me/balance', { authorization: `Bearer ${secret}` })
      return ok(body?.data?.available_balance ?? body?.data?.balance, 'CNY')
    },
  },
}

/**
 * OpenAI answers its billing endpoints only to a signed-in browser *session
 * key* (the `Bearer sess-...` value the console sends), never to a secret API
 * key. `credit_grants.total_available` is the prepaid credit; on an account
 * without prepaid credit the useful number is the remaining monthly limit
 * (`subscription.system_hard_limit_usd` minus this month's usage).
 */
async function probeOpenAIConsole(ctx, config) {
  const entry = config?.openai !== null && typeof config?.openai === 'object' ? config.openai : {}
  if (typeof entry.balance === 'number' && Number.isFinite(entry.balance)) {
    return {
      ...ok(entry.balance, entry.currency ?? 'USD'),
      note: '静态值（来自本地配置，非实时查询）',
    }
  }
  const sessionKey = typeof entry.sessionKey === 'string' && entry.sessionKey.length > 0
    ? entry.sessionKey
    : await secret(ctx, 'OPENAI_SESSION_KEY')
  if (sessionKey === undefined) {
    return { status: 'unconfigured', message: '在 dsh-account-balance-rows.json 里填入 openai.sessionKey（浏览器请求头里的 Bearer 值）' }
  }
  const headers = {
    authorization: `Bearer ${sessionKey}`,
    accept: '*/*',
    origin: 'https://platform.openai.com',
    referer: 'https://platform.openai.com/',
  }
  if (typeof entry.organization === 'string' && entry.organization.length > 0) {
    headers['openai-organization'] = entry.organization
  }
  const base = 'https://api.openai.com/v1/dashboard/billing'
  try {
    if (typeof entry.url === 'string' && entry.url.startsWith('http')) {
      const body = await getJson(entry.url, headers)
      if (typeof entry.pick === 'string' && entry.pick.length > 0) {
        const scale = Number(entry.scale ?? 1)
        return ok(Number(pick(body, entry.pick)) / (Number.isFinite(scale) && scale !== 0 ? scale : 1), entry.currency ?? 'USD')
      }
      return (ok(Number(body?.total_available), entry.currency ?? 'USD')) ?? { status: 'error', message: '自定义接口没有返回余额' }
    }
    const credits = await getJson(`${base}/credit_grants`, headers)
    const available = Number(credits?.total_available ?? 0)
    // The row shows the prepaid credit balance itself; the monthly allowance is a
    // separate fact and only appears in the hover note.
    const note = [`OpenAI 充值余额 $${Number.isFinite(available) ? available.toFixed(2) : '0.00'}`]
    try {
      const subscription = await getJson(`${base}/subscription`, headers)
      const limit = Number(subscription?.system_hard_limit_usd ?? subscription?.hard_limit_usd ?? 0)
      if (Number.isFinite(limit) && limit > 0) {
        let used = 0
        try {
          const now = new Date()
          const start = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10)
          const end = new Date(now.getTime() + 86400000).toISOString().slice(0, 10)
          const usage = await getJson(`${base}/usage?start_date=${start}&end_date=${end}`, headers)
          // `total_usage` is cents.
          used = Number(usage?.total_usage ?? 0) / 100
        } catch {
          used = 0
        }
        note.push(`本月额度上限 $${limit.toFixed(2)}，已用 $${used.toFixed(2)}`)
      }
    } catch {
      // The allowance is optional context; a credit read alone still answers.
    }
    return { status: 'ok', amount: Number.isFinite(available) ? available : 0, currency: 'USD', note: note.join('；') }
  } catch (error) {
    return { status: 'error', message: String(error?.message ?? error) }
  }
}

/**
 * Collect every numeric leaf of one JSON answer, keyed by its dotted path.
 * The Cephalon wallet is read this way because the platform does not publish
 * one fixed field name for the balance: whatever it answers is matched against
 * a short list of likely keys.
 */
function collectNumbers(value, path = ``, out = new Map()) {
  if (value === null || value === undefined) return out
  if (typeof value === `number` && Number.isFinite(value)) { out.set(path, value); return out }
  if (typeof value === `string` && /^-?\d+(?:\.\d+)?$/.test(value.trim())) { out.set(path, Number(value)); return out }
  if (Array.isArray(value)) { value.forEach((item, index) => collectNumbers(item, `${path}[${index}]`, out)); return out }
  if (typeof value === `object`) {
    for (const [key, child] of Object.entries(value)) collectNumbers(child, path.length === 0 ? key : `${path}.${key}`, out)
  }
  return out
}

/**
 * Read the Cephalon (端脑云) wallet. The user-center API answers only to a web
 * session token, so the token comes from the local config file or a credential;
 * the model API key is not enough.
 */
async function probeCephalon(ctx, config) {
  const entry = config?.cephalon !== null && typeof config?.cephalon === `object` ? config.cephalon : {}
  if (typeof entry.balance === `number` && Number.isFinite(entry.balance)) {
    return {
      ...ok(entry.balance, entry.currency ?? `CEP`),
      note: `静态值（来自本地配置，非实时查询）`,
    }
  }
  const token = typeof entry.token === `string` && entry.token.length > 0
    ? entry.token
    : await secret(ctx, `CEPHALON_SESSION_TOKEN`)
  if (token === undefined) {
    return { status: `unconfigured`, message: `在 dsh-account-balance-rows.json 里填入 cephalon.token（cephalon.cloud 网页请求里的 Bearer token）` }
  }
  const url = typeof entry.url === `string` && entry.url.startsWith(`http`)
    ? entry.url
    : `https://prod.unicorn.org.cn/cephalon/user-center/v1/user/balance?symbol_ids=1&symbol_ids=4`
  const headers = {
    authorization: `Bearer ${token}`,
    accept: `application/json`,
    origin: `https://cephalon.cloud`,
    referer: `https://cephalon.cloud/`,
    lang: `zh`,
  }
  try {
    const body = await getJson(url, headers)
    const code = Number(body?.code)
    if (Number.isFinite(code) && code !== 20000 && code !== 0) {
      const message = String(body?.msg ?? body?.message ?? ``)
      if (/失效|过期|token|未登录|unauthor/i.test(message)) {
        return { status: `unconfigured`, message: `端脑云的 token 已失效，请更新 cephalon.token` }
      }
      return { status: `error`, message: message.length > 0 ? message : `端脑云返回 code ${code}` }
    }
    const balances = body?.data?.balances
    const basic = Number(balances?.[`1`] ?? NaN)
    const validity = Number(balances?.[`4`] ?? NaN)
    const currency = entry.currency ?? `CNY`
    const perYuan = Number(entry.cepPerYuan ?? 1000)
    const divisor = Number.isFinite(perYuan) && perYuan > 0 ? perYuan : 1000
    if (Number.isFinite(basic)) {
      const amount = Math.round((basic / divisor) * 100) / 100
      const note = [`端脑云基础余额 ${basic} CEP ≈ ¥${(basic / divisor).toFixed(2)}`]
      if (Number.isFinite(validity) && validity !== 0) note.push(`赠送/有效期 ${validity} CEP ≈ ¥${(validity / divisor).toFixed(2)}`)
      note.push(`按 ¥1 = ${divisor} CEP 换算`)
      return { status: `ok`, amount, currency, note: note.join(`；`) }
    }
    const found = collectNumbers(body?.data ?? body)
    for (const [key, value] of found) {
      if (/balance|cep|credit|remain|amount|money/i.test(key)) {
        return { status: `ok`, amount: value, currency, note: `端脑云 ${key}（单位 ${currency}）` }
      }
    }
    return { status: `unknown` }
  } catch (error) {
    return { status: `error`, message: String(error?.message ?? error) }
  }
}

/** One caller-declared probe from the local config file. */
async function probeOverride(ctx, entry) {
  const headers = {}
  if (typeof entry.cookie === 'string' && entry.cookie.length > 0) headers.cookie = entry.cookie
  if (typeof entry.bearerRef === 'string' && entry.bearerRef.length > 0) {
    const value = await secret(ctx, entry.bearerRef)
    if (value !== undefined) headers.authorization = `Bearer ${value}`
  }
  if (entry.headers !== null && typeof entry.headers === 'object') Object.assign(headers, entry.headers)
  const body = await getJson(entry.url, headers)
  const value = pick(body, entry.pick ?? 'data.balance')
  const scale = Number(entry.scale ?? 1)
  const note = typeof entry.note === 'string' && entry.note.length > 0
    ? entry.note
    : (typeof entry.url === 'string' && entry.url.startsWith('data:')
      ? '静态值（来自本地配置，非实时查询）'
      : undefined)
  const parsed = ok(Number(value) / (Number.isFinite(scale) && scale !== 0 ? scale : 1), entry.currency ?? 'CNY')
  if (parsed === undefined) return undefined
  return { ...parsed, ...(note === undefined ? {} : { note }) }
}

/**
 * Locate the running WorkBuddy local bridge through the installed
 * `workbuddy-to-dsh` plugin (its effective host/port/token), falling back to
 * the default data directory + bridge token. Credentials never leave the
 * Host: only the local loopback token is read and used for `/v1/quota`.
 */
async function workbuddyBridge() {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? '.'
  const dshHome = process.env.DSH_HOME ?? path.join(home, '.dsh')
  const profileDir = process.env.DSH_PROFILE_DIR ?? path.join(dshHome, 'profiles', process.env.DSH_PROFILE || 'desktop')
  try {
    const modulePath = path.join(profileDir, 'node_modules', 'workbuddy-to-dsh', 'dsh-plugin', 'lib', 'index.js')
    if (fs.existsSync(modulePath)) {
      const mod = await import(pathToFileURL(modulePath).href)
      const root = typeof mod.detectProjectRoot === 'function' ? mod.detectProjectRoot('') : ''
      const env = typeof mod.readProjectEnv === 'function' ? mod.readProjectEnv(root) : {}
      const cfg = typeof mod.resolveConfig === 'function' ? mod.resolveConfig({}, env) : undefined
      if (cfg !== undefined && cfg !== null && typeof cfg.localToken === 'string' && cfg.localToken.length > 0) {
        return { host: cfg.bridgeHost, port: cfg.bridgePort, token: cfg.localToken }
      }
    }
  } catch {
    // Fall through to the persisted token file below.
  }
  const dataDir = process.env.WORKBUDDY_DATA_DIR || path.join(home, '.workbuddy-bridge')
  try {
    const token = fs.readFileSync(path.join(dataDir, 'bridge-token'), 'utf8').trim()
    if (token.length >= 16) return { host: '127.0.0.1', port: Number(process.env.WORKBUDDY_PORT) || 8790, token }
  } catch {
    // No token → bridge not installed/never started.
  }
  return undefined
}

/** WorkBuddy credits: read the bridge's `/v1/quota` with the loopback token. */
async function probeWorkBuddy(config) {
  try {
    const bridge = await workbuddyBridge()
    if (bridge === undefined) {
      return { status: 'unconfigured', message: '未找到 WorkBuddy 桥（先安装并登录 workbuddy-to-dsh）' }
    }
    const host = bridge.host === '0.0.0.0' || bridge.host === '::' ? '127.0.0.1' : bridge.host
    const response = await fetch(`http://${host}:${bridge.port}/v1/quota`, {
      headers: { authorization: `Bearer ${bridge.token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!response.ok) return { status: 'error', message: `WorkBuddy 桥返回 HTTP ${response.status}` }
    const quota = await response.json()
    if (quota === null || typeof quota !== 'object' || quota.ok === false) {
      return { status: 'error', message: String(quota?.error ?? 'WorkBuddy 积分不可用') }
    }
    const total = Number(quota.total)
    if (!Number.isFinite(total)) return { status: 'error', message: 'WorkBuddy 积分余额字段缺失' }
    const configuredRate = Number(config?.workbuddy?.creditCnyPer1000)
    const ratePer1000 = Number.isFinite(configuredRate) && configuredRate > 0
      ? configuredRate
      : WORKBUDDY_CREDIT_CNY_PER_1000
    const rate = ratePer1000 / 1000
    const packages = Array.isArray(quota.packages) ? quota.packages : []
    const detail = packages.map(pkg => {
      const name = typeof pkg?.name === 'string' && pkg.name !== '' ? pkg.name : String(pkg?.packageCode ?? '套餐')
      const remain = Number.isFinite(Number(pkg?.remain)) ? Number(pkg.remain) : '?'
      const size = Number.isFinite(Number(pkg?.size)) ? Number(pkg.size) : '?'
      return `${name} ${remain}/${size} ≈ ¥${round2(Number(remain) * rate)}`
    }).join('；')
    return {
      status: 'ok',
      // Consumed by both the account rows page and the mixed-model roster panel;
      // both render CNY so the number reads like every other provider's balance.
      amount: round2(total * rate),
      currency: 'CNY',
      note: `WorkBuddy ${total} 积分 ≈ ¥${round2(total * rate)}`
        + `（按 ¥${ratePer1000}/1,000 积分折算）`
        + (detail === '' ? '' : `；${detail}`),
    }
  } catch (error) {
    return { status: 'error', message: String(error?.message ?? error) }
  }
}

/**
 * GitHub Copilot quotas from the account's GitHub OAuth credential. The main
 * number is the remaining Chat allowance; the note carries completions,
 * premium interactions, and the reset date.
 */
async function probeGitHubCopilot(ctx) {
  let record
  try {
    record = await ctx.credentials.readRecord('llm-pi-ai/github-copilot')
  } catch {
    return { status: 'error', message: '读取 GitHub Copilot 凭据失败' }
  }
  const payload = record?.kind === 'grant' ? record.payload : undefined
  const githubToken = payload?.type === 'oauth' && typeof payload.refresh === 'string'
    ? payload.refresh
    : undefined
  if (githubToken === undefined) {
    return { status: 'unconfigured', message: 'GitHub Copilot 未登录，先用 GitHub OAuth 登录' }
  }
  try {
    const body = await getJson('https://api.github.com/copilot_internal/user', {
      authorization: `Bearer ${githubToken}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'GitHubCopilotChat/0.35.0',
    })
    const quotas = body?.quota_snapshots !== null && typeof body?.quota_snapshots === 'object'
      ? body.quota_snapshots
      : {}
    const chat = quotas.chat !== null && typeof quotas.chat === 'object' ? quotas.chat : {}
    const completions = quotas.completions !== null && typeof quotas.completions === 'object' ? quotas.completions : {}
    const premium = quotas.premium_interactions !== null && typeof quotas.premium_interactions === 'object'
      ? quotas.premium_interactions
      : {}
    const remaining = Number(chat.remaining)
    const entitlement = Number(chat.entitlement)
    if (!Number.isFinite(remaining)) return { status: 'error', message: 'GitHub Copilot 配额字段缺失' }
    const plan = body?.access_type_sku === 'free_limited_copilot'
      ? 'Free'
      : String(body?.copilot_plan ?? '').replace(/^./, letter => letter.toUpperCase())
    const reset = typeof body?.quota_reset_date === 'string' && body.quota_reset_date.length > 0
      ? `；额度重置 ${body.quota_reset_date}`
      : ''
    const note = `GitHub Copilot ${plan}：Chat ${remaining}/${Number.isFinite(entitlement) ? entitlement : '?'} 次，`
      + `补全 ${Number(completions.remaining ?? 0)}/${Number(completions.entitlement ?? 0)} 次，`
      + `Premium ${Number(premium.remaining ?? 0)}/${Number(premium.entitlement ?? 0)} 次${reset}`
    return {
      status: 'ok',
      amount: remaining,
      currency: 'REQUESTS',
      text: chat.unlimited === true ? '无限' : `${remaining} 次`,
      note,
    }
  } catch (error) {
    return { status: 'error', message: String(error?.message ?? error) }
  }
}

/**
 * ChatGPT (Codex) subscription quota from the stored OAuth credential. The
 * number is the smaller remaining share of the 5-hour and weekly windows; the
 * tooltip carries used percentages, plan/email, and reset times.
 */
async function probeOpenAICodex(ctx) {
  let record
  try {
    record = await ctx.credentials.readRecord('llm-pi-ai/openai-codex')
  } catch {
    return { status: 'error', message: '读取 ChatGPT (Codex) 凭据失败' }
  }
  const payload = record?.kind === 'grant' ? record.payload : undefined
  const access = payload?.type === 'oauth' && typeof payload.access === 'string' ? payload.access : undefined
  const accountId = typeof payload?.accountId === 'string' ? payload.accountId : undefined
  if (access === undefined || accountId === undefined) {
    return { status: 'unconfigured', message: 'ChatGPT (Codex) 未登录，先在设置里完成 OAuth 登录' }
  }
  try {
    const response = await fetch('https://chatgpt.com/backend-api/wham/usage', {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${access}`,
        'chatgpt-account-id': accountId,
        'user-agent': 'codex_cli_rs/0.0.0 (Windows)',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!response.ok) return { status: 'error', message: `ChatGPT 额度接口 HTTP ${response.status}` }
    const body = await response.json()
    const toWindow = value => {
      if (value === null || typeof value !== 'object') return undefined
      const used = Number(value.used_percent)
      if (!Number.isFinite(used)) return undefined
      return {
        used,
        remaining: Math.round(Math.max(0, Math.min(100, 100 - used)) * 10) / 10,
        resetAt: Number.isFinite(Number(value.reset_at)) ? Number(value.reset_at) : undefined,
      }
    }
    const primary = toWindow(body?.rate_limit?.primary_window)
    const secondary = toWindow(body?.rate_limit?.secondary_window)
    if (primary === undefined && secondary === undefined) {
      return { status: 'error', message: 'ChatGPT 额度字段缺失' }
    }
    const pct = value => Number.isInteger(value) ? String(value) : value.toFixed(1)
    const parts = []
    if (primary !== undefined) parts.push(`5h: ${pct(primary.remaining)}%`)
    if (secondary !== undefined) parts.push(`week: ${pct(secondary.remaining)}%`)
    const reset = seconds => {
      if (seconds === undefined) return ''
      const date = new Date(seconds * 1000)
      if (Number.isNaN(date.getTime())) return ''
      const pad = number => String(number).padStart(2, '0')
      return `，重置于 ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }
    const plan = typeof body?.plan_type === 'string' ? body.plan_type : ''
    const label = plan === '' ? 'ChatGPT' : `ChatGPT ${plan.charAt(0).toUpperCase()}${plan.slice(1)}`
    const email = typeof body?.email === 'string' ? `（${body.email}）` : ''
    const details = []
    if (primary !== undefined) details.push(`5 小时窗口已用 ${pct(primary.used)}%（余 ${pct(primary.remaining)}%）${reset(primary.resetAt)}`)
    if (secondary !== undefined) details.push(`每周窗口已用 ${pct(secondary.used)}%（余 ${pct(secondary.remaining)}%）${reset(secondary.resetAt)}`)
    if (body?.rate_limit?.limit_reached === true) details.push('本期额度已用完')
    const credits = body?.credits
    if (credits?.has_credits === true && credits.balance !== undefined) details.push(`额外额度 ${String(credits.balance)}`)
    const resetCredits = Number(body?.rate_limit_reset_credits?.available_count)
    if (Number.isFinite(resetCredits) && resetCredits > 0) details.push(`重置卡 ${resetCredits} 张`)
    const remaining = Math.min(...[primary, secondary].filter(window => window !== undefined).map(window => window.remaining))
    return {
      status: 'ok',
      amount: remaining,
      currency: 'PERCENT',
      ...(primary === undefined ? {} : { primaryRemaining: primary.remaining }),
      ...(secondary === undefined ? {} : { weeklyRemaining: secondary.remaining }),
      text: parts.join(' '),
      note: `${label}${email}：${details.join('；')}`,
    }
  } catch (error) {
    return { status: 'error', message: String(error?.message ?? error) }
  }
}

async function probe(ctx, id, config) {
  const overrides = config?.providers !== null && typeof config?.providers === 'object' ? config.providers : {}
  const override = overrides[id]
  if (override !== null && typeof override === 'object' && typeof override.url === 'string') {
    return (await probeOverride(ctx, override)) ?? { status: 'unknown' }
  }
  if (id === 'openai') return await probeOpenAIConsole(ctx, config)
  if (id === 'openai-codex') return await probeOpenAICodex(ctx)
  if (id === 'cephalon') return await probeCephalon(ctx, config)
  if (id === 'workbuddy' || id === 'workbuddy-native') return await probeWorkBuddy(config)
  if (id === 'github-copilot') return await probeGitHubCopilot(ctx)
  const probe = API_PROBES[id]
  if (probe === undefined) return { status: 'unknown' }
  const key = await secret(ctx, probe.keyRef)
  if (key === undefined) return { status: 'unconfigured', message: `${probe.keyRef} 未配置` }
  return (await probe.run(key)) ?? { status: 'unknown' }
}

async function balanceRoute(request, ctx) {
  const url = new URL(request.url)
  const ids = (url.searchParams.get('providers') ?? '')
    .split(',')
    .map(id => id.trim())
    .filter(id => id.length > 0 && id.length < 120)
    .slice(0, 24)
  const config = readConfig()
  try { ctx.logger.info(`[account-balance-rows] probe request: ${ids.join(`,`) || `(none)`}`) } catch {}
  const balances = {}
  // `refresh=1` skips whatever the previous probe kept.
  const force = url.searchParams.get(`refresh`) === `1`
  const answers = await Promise.all(ids.map(async id => {
    const hit = cache.get(id)
    if (!force && hit !== undefined && Date.now() - hit.at < CACHE_TTL_MS) return [id, hit.value]
    let value
    try {
      value = await probe(ctx, id, config)
    } catch (error) {
      value = { status: 'error', message: String(error?.message ?? error) }
    }
    cache.set(id, { at: Date.now(), value })
    try { ctx.logger.info(`[account-balance-rows] ${id} -> ${JSON.stringify(value).slice(0, 200)}`) } catch {}
    return [id, value]
  }))
  for (const [id, value] of answers) balances[id] = value
  return Response.json({ balances })
}

/**
 * Answer the model ids one provider route offers right now, as the picker sees them.
 * @param request - page request naming the provider ids.
 * @param ctx - injected host scope carrying the LLM registry.
 * @returns one outcome per provider id.
 */
async function modelsRoute(request, ctx) {
  const url = new URL(request.url)
  const ids = (url.searchParams.get('providers') ?? '')
    .split(',')
    .map(id => id.trim())
    .filter(id => id.length > 0 && id.length < 120)
    .slice(0, 12)
  const settingsNs = (url.searchParams.get('ns') ?? '').trim()
  const baseURL = (url.searchParams.get('baseURL') ?? '').trim()
  const api = (url.searchParams.get('api') ?? '').trim()
  const models = {}
  for (const id of ids) {
    if (settingsNs.length > 0) {
      try {
        const request = { provider: id, ...(baseURL.length > 0 ? { baseURL } : {}), ...(api.length > 0 ? { api } : {}) }
        const found = await ctx.llm.discoverModels(settingsNs, request)
        models[id] = { ok: true, value: found.map(model => ({ id: model.id, name: model.name })) }
        continue
      } catch (error) {
        // A route pi-ai ships no catalog for still has its configured list.
        try {
          const listed = await ctx.llm.listModels(id)
          models[id] = { ok: true, value: listed.map(model => ({ id: model.id, name: model.name })) }
        } catch {
          models[id] = { ok: false, message: String(error?.message ?? error) }
        }
        continue
      }
    }
    try {
      const listed = await ctx.llm.listModels(id)
      models[id] = { ok: true, value: listed.map(model => ({ id: model.id, name: model.name })) }
    } catch (error) {
      models[id] = { ok: false, message: String(error?.message ?? error) }
    }
  }
  return Response.json({ models })
}

/**
 * Relay one profile picture through the Host so the page loads it same-origin:
 * the desktop renderer cannot reach every picture CDN directly.
 * @param request - page request carrying the encoded picture address.
 * @returns picture bytes, or a refusal for any host outside the allowlist.
 */
async function avatarRoute(request, ctx) {
  const url = new URL(request.url)
  const target = url.searchParams.get('url') ?? ''
  let parsed
  try { parsed = new URL(target) } catch { return new Response(null, { status: 400 }) }
  if (parsed.protocol !== 'https:') return new Response(null, { status: 400 })
  const host = parsed.hostname.toLowerCase()
  if (!AVATAR_HOSTS.some(allowed => host === allowed || host.endsWith(`.${allowed}`))) {
    return new Response(null, { status: 403 })
  }
  try {
    const response = await fetch(parsed, {
      headers: { accept: 'image/*' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!response.ok) { try { ctx.logger.info(`[account-balance-rows] avatar relay HTTP ${response.status}`) } catch {} return new Response(null, { status: 502 }) }
    const type = response.headers.get('content-type') ?? ''
    if (!type.startsWith('image/')) return new Response(null, { status: 502 })
    const body = await response.arrayBuffer()
    if (body.byteLength === 0 || body.byteLength > 4 * 1024 * 1024) return new Response(null, { status: 502 })
    return new Response(body, { headers: { 'content-type': type, 'cache-control': 'public, max-age=1800' } })
  } catch {
    return new Response(null, { status: 502 })
  }
}
// #endregion

/**
 * Publish public questionnaire options before browser plugins activate, and
 * serve the per-provider balance probe the account settings client renders.
 * @param ctx - Host context collecting page initialization data.
 * @param config - validated deployment options.
 */
function apply(ctx, config) {
  ctx.inject(['settings'], (scope) => {
    scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber))
  })
  ctx.on('webserver/index-inject', (table) => {
    table.push({
      kind: 'global',
      name: CONTACT_CONFIG_GLOBAL,
      value: {
        contactFormUrl: config.contactFormUrl,
        contactSource: config.contactSource,
      },
    })
  })
  ctx.inject(['connection', 'credentials', 'llm'], (scope) => {
    scope.effect(
      () => scope.connection.fetch.register({
        path: ROUTE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: request => balanceRoute(request, scope),
      }),
      'account-balance-rows: provider balance route',
    )
    scope.effect(
      () => scope.connection.fetch.register({
        path: AVATAR_ROUTE,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: request => avatarRoute(request, scope),
      }),
      'account-balance-rows: avatar relay route',
    )
    scope.effect(
      () => scope.connection.fetch.register({
        path: MODELS_ROUTE,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: request => modelsRoute(request, scope),
      }),
      'account-balance-rows: provider model route',
    )
  })
}

export { Config, apply }
