/*!
 * @name 墨澜聚合音源
 * @description 全平台支持flac，qq/wy/kw/kg/mg支持母带，新增汽水音乐
 * @version 2.4.0
 * @author 白姬9527(2449067834)
 * @homepage https://github.com/baiji6/molanyinyueyuan
 * @license MIT
 * @update 2026-11-29
 * @changelog
 *    1. 汽水新增hi_res/spatial加密音质并透传spade_a
 *    2. 酷我主API换官方nmobi接口并透传ekey
 * @tx_cookie null
 * @wy_cookie null
 */

const { EVENT_NAMES, request, on, send, currentScriptInfo } = globalThis.lx

// ==================== 解析头部注解 ====================

const currentScript = currentScriptInfo
  ? currentScriptInfo.rawScript
  : (typeof document !== 'undefined' ? document.currentScript?.textContent || '' : '')

const parseHeader = (str) => {
  const comment = /^\/\*!(?:.|\n)+?\*\//.exec(str)?.[0]
  if (!comment) return {}
  const result = {}
  const pairs = [
    { key: 'tx_cookie', regex: /\*\s*@tx_cookie\s+(.+)/ },
    { key: 'wy_cookie', regex: /\*\s*@wy_cookie\s+(.+)/ },
  ]
  for (const { key, regex } of pairs) {
    const match = regex.exec(comment)
    const val = match?.[1]?.trim()
    result[key] = (!val || val === 'null') ? '' : val
  }
  return result
}

const config = parseHeader(currentScript)
const TX_COOKIE = config.tx_cookie
const WY_COOKIE = config.wy_cookie
const HAS_TX_COOKIE = !!TX_COOKIE
const HAS_WY_COOKIE = !!WY_COOKIE

// ==================== 运行参数（缓存 / 限流，仿照云记） ====================

const CACHE_TTL = 1200000          // URL 缓存有效期：20 分钟
const CACHE_MAX_ENTRIES = 500      // 缓存条目上限，超出后清理过期 + 最旧记录
const RATE_LIMIT_MAX = 3           // 限流窗口内允许的最大请求数
const RATE_LIMIT_WINDOW = 1000     // 限流窗口：1 秒
const RATE_LIMIT_MAX_WAIT = 1500   // 触发限流后最长排队等待时间（超时则抛错）
const LOG_DEBUG = false            // 调试日志开关

const DEBUGLog = (...args) => {
  if (LOG_DEBUG) console.log('[墨澜-DEBUG]', ...args)
}

// ==================== 音质列表 ====================

const QUALITY_FULL = {
  // QQ 主接口为落月v2（v3 备用），无需 Cookie 即可取到高音质，故不再按 Cookie 收敛音质档位
  tx: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'atmos_plus', 'master'],
  wy: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'master'],
  // 酷我主接口 nmobi 全音质：4000kflac=hires/flac24bit、20900kmflac=master、20201kmflac=atmos、20501kmflac=atmos_plus
  kw: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'atmos_plus', 'master'],
  kg: ['128k', '320k', 'flac', 'hires', 'atmos', 'master'],
  // 咪咕主接口已切换为云记（海堂），支持无损/24bit/全景声/母带
  mg: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'master'],
  // 汽水：明文 Q08=128k、Q06=320k、Q02=无损、Q01=母带；
  // 加密档 Q04=hi_res(hires/flac24bit)、Q05a=spatial(atmos/atmos_plus)，返回 spade_a 交客户端 CENC 解密
  qs: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'atmos_plus', 'master'],
  // 部分检测工具/客户端以 sd 作为汽水代号，与 qs 同时保留，共用同一套后端
  sd: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'atmos_plus', 'master'],
  // JOOX 与 QQ 相比不开放 atmos_plus；flac24bit 在后端内部映射到 hires
  joox: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'master'],
}

const MUSIC_QUALITY = Object.assign({}, QUALITY_FULL, {
  // 网易云仍走 ikun 接口，未配置 Cookie 时保持只开放基础音质（与原版一致）
  wy: HAS_WY_COOKIE ? QUALITY_FULL.wy : ['128k', '320k', 'flac'],
})

const MUSIC_SOURCE = Object.keys(MUSIC_QUALITY)

// ==================== 工具函数 ====================

const isBufferLike = (obj) => obj && typeof obj === 'object' && (
  (typeof Buffer !== 'undefined' && typeof Buffer.isBuffer === 'function' && Buffer.isBuffer(obj)) ||
  (typeof obj.constructor === 'function' && obj.constructor.name === 'Buffer')
)

const parseBody = (body) => {
  if (body == null) return body
  const tryJson = (str) => {
    if (typeof str !== 'string') return str
    const trimmed = str.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('"')) {
      try { return JSON.parse(trimmed) } catch (e) {}
    }
    return str
  }
  if (typeof body === 'string') return tryJson(body)
  if (isBufferLike(body)) {
    try {
      const text = globalThis.lx?.utils?.buffer?.bufToString
        ? globalThis.lx.utils.buffer.bufToString(body, 'utf-8')
        : (typeof Buffer !== 'undefined' ? Buffer.from(body).toString('utf-8') : String(body))
      return tryJson(text)
    } catch (e) {
      return body
    }
  }
  return body
}

// 带超时保护的请求（超时逻辑仿照云记：JS 层兜底，避免后端长时间无响应）
const httpFetch = (url, options = { method: 'GET' }) => new Promise((resolve, reject) => {
  const timeout = options.timeout || 15000
  let settled = false
  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    reject(new Error('请求超时 ' + timeout + 'ms'))
  }, timeout)
  request(url, options, (err, resp) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    if (err) return reject(err)
    resolve({
      body: parseBody(resp.body),
      statusCode: resp.statusCode,
      headers: resp.headers || {},
    })
  })
})

// ==================== baimusic QQ 加密工具（备用后端） ====================

const _u8 = (arr) => {
  const bytes = new Uint8Array(arr.length)
  for (let i = 0; i < arr.length; i++) bytes[i] = arr[i]
  return bytes
}

const _utf8Encode = (str) => {
  const bytes = []
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
        i++
      }
    }
    if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63))
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
    } else {
      bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
    }
  }
  return _u8(bytes)
}

const _base64Encode = (bytes) => {
  const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0
    out += b64[b0 >> 2]
    out += b64[((b0 & 3) << 4) | (b1 >> 4)]
    out += i + 1 < bytes.length ? b64[((b1 & 15) << 2) | (b2 >> 6)] : '='
    out += i + 2 < bytes.length ? b64[b2 & 63] : '='
  }
  return out
}

const _base64Decode = (str) => {
  const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const map = {}
  for (let i = 0; i < b64.length; i++) map[b64[i]] = i
  str = str.replace(/=+$/, '')
  const out = []
  let buffer = 0, bits = 0
  for (let i = 0; i < str.length; i++) {
    buffer = (buffer << 6) | map[str[i]]
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >> bits) & 0xff)
    }
  }
  return _u8(out)
}

const _hexDecode = (hex) => {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16)
  return out
}

const _sha256 = (bytes) => {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]
  const l = bytes.length
  const bitLen = l * 8
  const padded = new Uint8Array(((l + 8) >> 6 << 6) + 64)
  padded.set(bytes)
  padded[l] = 0x80
  const dv = new DataView(padded.buffer)
  dv.setUint32(padded.length - 4, bitLen >>> 0, false)
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false)
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19
  const w = new Array(64)
  const rotr = (x, n) => (x >>> n) | (x << (32 - n))
  for (let i = 0; i < padded.length; i += 64) {
    for (let t = 0; t < 16; t++) w[t] = dv.getUint32(i + t * 4, false)
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3)
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10)
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + K[t] + w[t]) | 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) | 0
      h = g; g = f; f = e; e = (d + temp1) | 0
      d = c; c = b; b = a; a = (temp1 + temp2) | 0
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0
  }
  const toHex = (x) => ('00000000' + (x >>> 0).toString(16)).slice(-8)
  return toHex(h0) + toHex(h1) + toHex(h2) + toHex(h3) + toHex(h4) + toHex(h5) + toHex(h6) + toHex(h7)
}

const _hmacSha256Hex = (key, msg) => {
  const k = key.length > 64 ? _hexDecode(_sha256(key)) : key
  const ipad = new Uint8Array(64)
  const opad = new Uint8Array(64)
  for (let i = 0; i < 64; i++) ipad[i] = 0x36
  for (let i = 0; i < 64; i++) opad[i] = 0x5c
  for (let i = 0; i < k.length; i++) { ipad[i] ^= k[i]; opad[i] ^= k[i] }
  const inner = new Uint8Array(ipad.length + msg.length)
  inner.set(ipad)
  inner.set(msg, ipad.length)
  const outer = new Uint8Array(opad.length + 32)
  outer.set(opad)
  outer.set(_hexDecode(_sha256(inner)), opad.length)
  return _sha256(outer)
}

// 魔改 AES SBOX
const _SBOX = [
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]

const _buildMagicSbox = () => {
  const s = _SBOX.slice()
  const swaps = [[0, 99], [82, 120], [160, 224], [27, 212]]
  for (const [a, b] of swaps) { const t = s[a]; s[a] = s[b]; s[b] = t }
  return s
}

const _REQ_KEY = _u8([0x4b, 0x72, 0x9a, 0xf3, 0x1d, 0x88, 0xc5, 0x07, 0xbe, 0x34, 0x61, 0xaa, 0x09, 0x55, 0xe2, 0x7c])
const _REQ_IV = _u8([0x3f, 0x91, 0x6d, 0x04, 0xba, 0x27, 0xcc, 0x58, 0x14, 0xf9, 0x8b, 0xe0, 0x72, 0x4a, 0xd6, 0x01])
const _RESP_KEY = _u8([0x9c, 0x4e, 0x71, 0xb2, 0xda, 0x38, 0x06, 0xf5, 0x83, 0xcc, 0x1a, 0x47, 0x29, 0xe8, 0x5d, 0xbf])
const _HMAC_KEY = _u8([0x5a, 0x1f, 0x8e, 0x3c, 0xb7, 0x92, 0x64, 0x0d, 0xfa, 0x48, 0x15, 0x7b, 0xe3, 0xc9, 0x2a, 0x86])

const _magicAesEncrypt = (plaintext) => {
  const bytes = _utf8Encode(plaintext)
  const padLen = 16 - (bytes.length % 16)
  const padByte = padLen ^ 90
  const padded = new Uint8Array(bytes.length + padLen)
  padded.set(bytes)
  for (let i = bytes.length; i < padded.length; i++) padded[i] = padByte
  const sbox = _buildMagicSbox()
  const key = _REQ_KEY
  const iv = _REQ_IV.slice()
  const out = new Uint8Array(padded.length)
  for (let i = 0; i < padded.length; i += 16) {
    const block = new Array(16)
    for (let j = 0; j < 16; j++) block[j] = (padded[i + j] & 0xff) ^ iv[j]
    for (let j = 0; j < 16; j++) block[j] = sbox[block[j]]
    for (let j = 0; j < 16; j++) block[j] = block[j] ^ key[j]
    const shifted = new Array(16)
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < 4; c++)
        shifted[r * 4 + c] = block[r * 4 + ((c + r) % 4)]
    for (let j = 0; j < 16; j++) { out[i + j] = shifted[j]; iv[j] = shifted[j] }
  }
  return _base64Encode(out)
}

const _rc4Decrypt = (b64) => {
  const data = _base64Decode(b64)
  const key = _RESP_KEY
  const s = new Array(256)
  for (let i = 0; i < 256; i++) s[i] = i
  let j = 0
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 0xff
    const t = s[i]; s[i] = s[j]; s[j] = t
  }
  const out = new Uint8Array(data.length)
  let i = 0; j = 0
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 0xff
    j = (j + s[i]) & 0xff
    const t = s[i]; s[i] = s[j]; s[j] = t
    out[k] = data[k] ^ s[(s[i] + s[j]) & 0xff]
  }
  let result = ''
  for (let ci = 0; ci < out.length;) {
    const b = out[ci]
    if (b < 0x80) { result += String.fromCharCode(b); ci++ }
    else if (b >= 0xc0 && b < 0xe0) { result += String.fromCharCode(((b & 31) << 6) | (out[ci + 1] & 63)); ci += 2 }
    else if (b >= 0xe0 && b < 0xf0) { result += String.fromCharCode(((b & 15) << 12) | ((out[ci + 1] & 63) << 6) | (out[ci + 2] & 63)); ci += 3 }
    else { const cp = ((b & 7) << 18) | ((out[ci + 1] & 63) << 12) | ((out[ci + 2] & 63) << 6) | (out[ci + 3] & 63); result += String.fromCharCode(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 1023)); ci += 4 }
  }
  return result
}

// ==================== 酷我流媒体音质Level映射（175.27.166.236:8928 专用） ====================

const KW_STREAM_LEVEL_MAP = {
  '128k': '128k',
  '192k': '128k',
  '320k': '320k',
  flac: 'flac',
  flac24bit: 'flac',
  hires: 'hires',
  atmos: 'atmos',
  atmos_plus: 'atmos_plus',
  master: 'master',
}

// ==================== 星海 API 适配（对齐星海音乐源 v3.2.19） ====================
// 1. 主域名换为 yy1.zddyr.top（避开部分地区 DNS 拦截），原 yy.zddyr.top 降为备用域名；
// 2. 服务端自 2026-11 起只承认 /lx/api/token.php 签发的 xh3. 令牌，
//    本地自签令牌一律按未授权处理，所有后端请求必须带 X-Token；
// 3. 主域名网络失败或 5xx 时自动切备用域名重试一次；
// 4. 旧备用线路域名已返回 410 废弃，不再使用。

const XH_PRIMARY_HOST = 'yy1.zddyr.top'
const XH_BACKUP_HOST = 'yy.zddyr.top'
const XH_BACKEND_PATH = '/lx/api/'
const XH_TOKEN_PATH = '/lx/api/token.php'
const XH_TOKEN_TTL = 4 * 60 * 1000      // 服务端有效期 5 分钟，提前 1 分钟换新
const XH_UA = 'lx-music'

const xhBuildClient = () => {
  let dev = 'Linux'
  try {
    const p = String(globalThis.lx?.env?.platform || '').toLowerCase()
    if (p.indexOf('android') !== -1) dev = 'Android'
    else if (p.indexOf('ios') !== -1) dev = 'iOS'
    else if (p.indexOf('win') !== -1) dev = 'Windows'
    else if (p.indexOf('mac') !== -1) dev = 'macOS'
  } catch (e) {}
  return 'XingHaiMusicSource/v3.2.19 (' + dev + ')'
}

const XH_CLIENT = xhBuildClient()

let xhDeviceId = ''
let xhToken = ''
let xhTokenTs = 0
let xhTokenPromise = null
let xhLastMismatchRefresh = 0
const XH_MISMATCH_COOLDOWN = 30000

const xhGenDeviceId = () => 'lx-online-' + Math.random().toString(36).substring(2, 8) + Date.now().toString(36).slice(-4)

const xhBuildUrl = (host, path, query) => 'https://' + host + path + (query ? '?' + query : '')

// 主域名失败（网络错误 / 5xx）自动切备用域名；其余状态码原样交上层判定
const xhRawRequest = async (url, options, allowFallback = true) => {
  const backupUrl = url.indexOf(XH_PRIMARY_HOST) !== -1
    ? url.replace(XH_PRIMARY_HOST, XH_BACKUP_HOST)
    : ''
  let first = null
  try {
    first = await httpFetch(url, options)
  } catch (e) {
    first = null
  }
  const failed = !first || (typeof first.statusCode === 'number' && first.statusCode >= 500)
  if (!failed) return first
  if (!allowFallback || !backupUrl || backupUrl === url) {
    if (first) return first
    throw new Error('星海主域名请求失败')
  }
  return await httpFetch(backupUrl, options)
}

const xhFetchToken = async () => {
  if (!xhDeviceId) xhDeviceId = xhGenDeviceId()
  const url = xhBuildUrl(XH_PRIMARY_HOST, XH_TOKEN_PATH, 'device_id=' + encodeURIComponent(xhDeviceId))
  try {
    const r = await xhRawRequest(url, {
      method: 'GET', timeout: 6000,
      headers: { 'User-Agent': XH_UA, 'X-Client': XH_CLIENT },
    })
    const t = r.body && r.body.data && r.body.data.token
    return (typeof t === 'string' && t) ? t : ''
  } catch (e) {
    return ''
  }
}

const xhEnsureToken = async (force = false) => {
  if (!force && xhToken && (Date.now() - xhTokenTs) <= XH_TOKEN_TTL) return
  if (!xhTokenPromise) xhTokenPromise = xhFetchToken()
  let tk = ''
  try { tk = await xhTokenPromise } catch (e) { tk = '' }
  xhTokenPromise = null
  if (tk) {
    xhToken = tk
    xhTokenTs = Date.now()
  }
}

// 服务端判定令牌不可用（过期 / 换网 IP 不符 / 非服务器签发）时刷新一次重试。
// 换网导致的 tk_mismatch 刷新一次即可自愈；加冷却避免同一轮多后端重复签发令牌放大请求量。
const xhNeedRefresh = (body) => {
  const a = body && body.auth
  if (!a) return false
  if (a.device_id === 'untrusted-token' || !!a.tk_error) return true
  return a.tk_mismatch === true && (Date.now() - xhLastMismatchRefresh) >= XH_MISMATCH_COOLDOWN
}

const xhApiGet = async (params, opts = {}, retried = false) => {
  await xhEnsureToken()
  if (!xhToken) throw new Error('获取星海服务器令牌失败，请检查网络后重试')
  const host = opts.host || XH_PRIMARY_HOST
  const query = Object.keys(params)
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(params[k] == null ? '' : params[k]))
    .join('&')
  const res = await xhRawRequest(xhBuildUrl(host, XH_BACKEND_PATH, query), {
    method: 'GET', timeout: 10000,
    headers: {
      'User-Agent': XH_UA,
      'X-Token': xhToken,
      'X-Client': XH_CLIENT,
    },
  }, opts.allowFallback !== false)

  if (!retried && xhNeedRefresh(res.body)) {
    xhLastMismatchRefresh = Date.now()
    xhToken = ''
    xhTokenTs = 0
    xhTokenPromise = null
    await xhEnsureToken(true)
    return await xhApiGet(params, opts, true)
  }
  return res
}

// 统一解析后端响应：非 200 直接抛错，403 说明聚合接口被屏蔽
const xhApiData = (res, name) => {
  const d = res.body
  if (res.statusCode === 403) throw new Error(name + ': 聚合接口返回403')
  if (!d || Number(d.code) !== 200) {
    throw new Error(name + ': ' + ((d && (d.msg || d.message)) || ('HTTP ' + res.statusCode)))
  }
  return d
}

// ==================== 云记（海堂）通用接口 ====================

const HTS_API_HOSTS = [
  'https://musicserver.haitangw.cc/v1/', // 云记主线路
  'https://qt.haitangw.net/v1/',         // 云记备用线路
]

const HTS_UA = 'Mozilla/5.0 (Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'

const genRequestId = () => {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let suffix = ''
  for (let i = 0; i < 10; i++) suffix += chars[Math.floor(Math.random() * chars.length)]
  return 'qm-muwat0on-' + suffix
}

// 云记 QQ 音质 → 海堂 level
const HTS_TX_LEVEL = {
  '128k': 'standard',
  '320k': 'exhigh',
  flac: 'lossless',
  flac24bit: 'hires',
  hires: 'hires',
  atmos: 'hires',
  atmos_plus: 'sur',
  master: 'jymaster',
}

// 云记的线路策略：主线路不可用时自动切备用线路
const htsResolveUrl = async (source, rid, level) => {
  const errors = []
  for (const host of HTS_API_HOSTS) {
    try {
      const res = await httpFetch(host + 'music/resolve-url', {
        method: 'POST',
        timeout: 10000,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': HTS_UA,
          'x-request-id': genRequestId(),
        },
        body: { source: source, rid: String(rid), level: level },
      })
      const d = res.body
      if (d && d.data && d.data.url) return d.data.url
      errors.push(host + ' -> ' + ((d && (d.message || d.msg)) || ('HTTP ' + res.statusCode)))
    } catch (e) {
      errors.push(host + ' -> ' + e.message)
    }
  }
  throw new Error(errors.join(' | ') || '无可用播放链接')
}

// ==================== QMCv2 API（QQ音乐主接口） ====================
// 返回 .mgg/.mflac/.mmp4 加密封装及完整签名 URL，由二改版洛雪客户端的 QMCv2 逻辑解密。
const QMC_TX_API = 'http://molan.guoyue2010.cn/qmc.php'
const QMC_TX_QUALITY = {
  '128k': 'standard',
  '320k': 'exhigh',
  flac: 'lossless',
  flac24bit: 'hires',  // 用户给定的七档无独立 flac24bit，复用 hires
  hires: 'hires',
  atmos: 'zpyz',
  atmos_plus: 'zpqj',
  master: 'jymaster',
}

const qmcResolveTx = async (mid, quality) => {
  const level = QMC_TX_QUALITY[quality]
  if (!level) throw new Error('QMCv2: 不支持音质 ' + quality)
  if (!mid) throw new Error('QMCv2: 缺少歌曲ID')
  const api = QMC_TX_API + '?id=' + encodeURIComponent(mid) + '&level=' + encodeURIComponent(level)
  const res = await httpFetch(api, {
    method: 'GET',
    timeout: 15000,
    headers: { 'X-API-key': 'molan', 'Accept': 'application/json' },
  })
  const d = res.body
  if (!d || typeof d !== 'object') throw new Error('QMCv2: 响应不是 JSON（HTTP ' + res.statusCode + '）')
  if (res.statusCode === 401 || Number(d.code) === 401 && !d.data) {
    throw new Error('QMCv2: ' + (d.msg || d.message || 'API-Key 无效或该歌曲无此音质'))
  }
  const data = d.data && typeof d.data === 'object' ? d.data : null
  if (Number(d.code) !== 200 || !data || !data.url) {
    throw new Error('QMCv2: ' + (d.msg || d.message || ('未返回播放地址（code=' + d.code + '）')))
  }
  // 新版 musicex 容器不内嵌密钥，ekey 必须显式交给客户端做 QMCv2 解密。
  // url 保留全部原始签名参数（guid/vkey/uin/fromtag/redirect 一律不动），不再拼进 query。
  // 双字段兼容：ekey 供 lx-x 二改版读取，qmc2_ekey 供 mpdl 等读取该字段名的客户端使用。
  const ekey = typeof data.ekey === 'string' ? data.ekey.trim() : ''
  const url = String(data.url)
  if (ekey) {
    const m = url.match(/\.([a-z0-9]{2,8})(?:\?|$)/i)
    return { url, ekey, qmc2_ekey: ekey, ...(m ? { format: m[1].toLowerCase() } : {}) }
  }
  // 无 ekey 时返回纯字符串 url，交给客户端的 QMC 补钥兜底逻辑处理。
  return url
}

// ==================== 落月 API（vkeys，QQ音乐专用） ====================

const VKEYS_TX_API = {
  v2: 'https://api.vkeys.cn/v2/music/tencent/geturl',      // 落月v2（主）
  v3: 'https://api.vkeys.cn/music/tencent/song/link',      // 落月v3（备）
}

// 墨澜音质 → 落月 quality 编号（由接口方提供）
const VKEYS_TX_QUALITY = {
  '128k': 6,
  '320k': 8,
  flac: 10,
  hires: 11,
  atmos: 13,
  atmos_plus: 16,  // 注：接口回显的档位名为“AI人声消音(试验)”，但实测音频人声完整，按 atmos_plus 正常使用
  master: 14,
  flac24bit: 11,   // 落月无独立 24bit 编号，按 hires 请求
}

const VKEYS_UA = 'Mozilla/5.0 (Linux; Android 13; V2254A Build/TP1A.220624.014) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'

// 单次请求：只负责取回原始结果，不做业务判定
const vkeysQuery = async (ver, mid, q) => {
  const api = VKEYS_TX_API[ver] + '?mid=' + encodeURIComponent(mid) + '&quality=' + q
  const res = await httpFetch(api, {
    method: 'GET',
    timeout: 12000,
    headers: {
      'User-Agent': VKEYS_UA,
      'Accept': 'application/json, text/plain, */*',
    },
  })

  const d = res.body
  if (!d || typeof d !== 'object') {
    throw new Error('落月' + ver + ': 响应不是 JSON（HTTP ' + res.statusCode + '）')
  }

  // v2 成功码 200，v3 成功码 0
  const okCode = ver === 'v2' ? d.code === 200 : d.code === 0
  const data = d.data && typeof d.data === 'object' ? d.data : null
  if (!okCode || !data || !data.url) {
    throw new Error('落月' + ver + ': ' + (d.message || d.msg || ('未返回播放地址（code=' + d.code + '）')))
  }

  return {
    url: String(data.url),
    tag: String(data.quality || ''),   // v3 不返回该字段
    kbps: Number(data.kbps) || 0,
  }
}

// 业务判定：返回空串表示可用，否则为拒绝原因
const vkeysRejectReason = (r) => {
  // 无版权/无该档位资源时，落月会降级返回试听片段（RS02 前缀，约 28kbps）。
  // 试听片段不属于任何音质档位（128k 同样不是），一律交给下一后端；
  // 整条链路都拿不到正式链接时，再由末尾的“试听兜底”后端接收，保证至少能播放
  const isTrial = r.tag.indexOf('试听') !== -1 || /\/RS0\d/i.test(r.url) || (r.kbps > 0 && r.kbps < 64)
  if (isTrial) return '该曲仅返回试听片段'
  return ''
}

// 试听兜底：仅在全部后端都失败时调用（见 TX_BACKENDS 末尾），返回试听片段让用户至少能听
const vkeysResolveTrial = async (ver, mid) => {
  const r = await vkeysQuery(ver, mid, VKEYS_TX_QUALITY['128k'])
  return r.url
}

// 是否为真母带：v2 会带“母带”标记，v3 不带标记但文件为 AI0000 前缀、码率 6000kbps 级
const vkeysIsMaster = (r) => r.tag.indexOf('母带') !== -1 || r.kbps >= 3000 || /\/AI0\d/i.test(r.url)

/**
 * 落月 API 解析 QQ 音乐直链
 * @param {'v2'|'v3'} ver 接口版本
 * @param {string} mid QQ 音乐 songmid
 * @param {string} quality 墨澜音质名
 */
const vkeysResolveTx = async (ver, mid, quality) => {
  const q = VKEYS_TX_QUALITY[quality]
  if (q === undefined) throw new Error('落月' + ver + ': 不支持音质 ' + quality)
  if (!mid) throw new Error('落月' + ver + ': 缺少歌曲ID')

  const first = await vkeysQuery(ver, mid, q)
  const reason = vkeysRejectReason(first)
  if (reason) throw new Error('落月' + ver + ': ' + reason)

  // v2 的 14 号档位常把无母带资源的歌曲降级成“臻品全景声”（30MB 级、1022kbps），
  // 而 v3 同档位能给真母带（实测 188MB、6020kbps）：母带档位不达标时换版本再问一次，
  // 另一版本也没有母带时，仍回落首次得到的全景声，避免整首失败
  if (quality === 'master' && !vkeysIsMaster(first)) {
    const other = ver === 'v2' ? 'v3' : 'v2'
    try {
      const alt = await vkeysQuery(other, mid, q)
      if (vkeysIsMaster(alt) && !vkeysRejectReason(alt)) {
        DEBUGLog('[tx] 落月' + ver + ' 母带档位实为 ' + (first.tag || first.kbps + 'kbps') + '，改用落月' + other + ' 母带')
        return alt.url
      }
    } catch (e) {
      DEBUGLog('[tx] 落月' + other + ' 母带补充请求失败: ' + e.message)
    }
  }

  DEBUGLog('[tx] 落月' + ver + ' 命中: ' + (first.tag || q) + ' ' + first.kbps + 'kbps')
  return first.url
}

// ==================== 咪咕音质路径重写（取自云记） ====================
// 云记策略：接口固定按 standard 解析，再按面板音质改写 CDN 路径，从而拿到更高音质
const MG_PATH_DEFAULT = '标清高清/MP3_128_16_Stero'

const MG_QUALITY_PATH = {
  '128k': { dir: MG_PATH_DEFAULT, ext: '.mp3' },
  '320k': { dir: '标清高清/MP3_320_16_Stero', ext: '.mp3' },
  flac: { dir: '歌曲下载/flac', ext: '.flac' },
  flac24bit: { dir: '歌曲下载/flac_24bit', ext: '.flac' },
  hires: { dir: '歌曲下载/flac_24bit', ext: '.flac' },
  atmos: { dir: '歌曲下载/wav_3d', ext: '.wav' },
  master: { dir: '歌曲下载/wav_32bit', ext: '.wav' },
}

const MG_ANY_QUALITY_PATH_RE = /(?:标清高清|歌曲下载)\/(?:MP3_(?:128|320)_16_Stero|flac(?:_24bit)?|wav_3d|wav_32bit)/i

const rewriteMiguUrl = (rawUrl, quality) => {
  if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl
  const target = MG_QUALITY_PATH[quality]
  if (!target) return rawUrl
  try {
    const decoded = decodeURIComponent(rawUrl)
    const pathOnly = decoded.split('?')[0]
    const hasTargetExt = pathOnly.slice(-target.ext.length).toLowerCase() === target.ext
    // 已经是目标档位时不去 query，完整保留官方 v2.4 返回的签名。
    if (pathOnly.indexOf(target.dir) !== -1 && hasTargetExt) return rawUrl
    if (!MG_ANY_QUALITY_PATH_RE.test(pathOnly)) {
      DEBUGLog('[mg] 未识别咪咕音质路径，保留接口原链')
      return rawUrl
    }
    let u = pathOnly.replace(MG_ANY_QUALITY_PATH_RE, target.dir)
    u = u.replace(/\.(?:mp3|m4a|flac|wav)$/i, target.ext)
    if (u === pathOnly) return rawUrl
    // 旧签名绑定原路径；只有确实改拼档位时才去掉 query。
    return encodeURI(u)
  } catch (e) {
    DEBUGLog('[mg] URL 重写失败，返回原始链接', e.message)
    return rawUrl
  }
}

// 咪咕多数歌曲只有 128k/无损，直接改写 24bit/母带 路径会 404，故按档位探测可用性后再返回
const MG_QUALITY_CHAIN = {
  master: ['master', 'flac', '320k', '128k'],
  atmos: ['atmos', 'flac', '320k', '128k'],
  hires: ['hires', 'flac', '320k', '128k'],
  flac24bit: ['flac24bit', 'flac', '320k', '128k'],
  flac: ['flac', '320k', '128k'],
  '320k': ['320k', '128k'],
  '128k': ['128k'],
}

const probePlayable = async (url) => {
  try {
    const res = await httpFetch(url, {
      method: 'HEAD',
      timeout: 5000,
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36' },
    })
    return res.statusCode >= 200 && res.statusCode < 400
  } catch (e) {
    // 探测本身失败时放行，宁可交回请求档位也不额外降级
    return true
  }
}

const resolveMiguUrl = async (rawUrl, quality) => {
  if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl
  const chain = MG_QUALITY_CHAIN[quality] || [quality]
  let lastUrl = rawUrl
  for (let i = 0; i < chain.length; i++) {
    const url = rewriteMiguUrl(rawUrl, chain[i])
    if (!url) continue
    if (url === lastUrl && i > 0) continue          // 与上一档位结果相同，跳过重复探测
    lastUrl = url
    if (url === rawUrl) return url                  // 非咪咕 CDN，无法改写，直接返回
    if (i === chain.length - 1) return url          // 兜底档位（128k）不再探测
    if (await probePlayable(url)) return url
    DEBUGLog('[mg] 档位不可用，降级重试:', chain[i], '->', chain[i + 1])
  }
  return lastUrl
}

// ==================== QQ音乐 后端接口列表（按优先级排列） ====================

const TX_BACKENDS = [

  // === 主接口: QMCv2（客户端负责解密封装） ===
  {
    name: 'QMCv2 QQ',
    fetch: async (songmid, quality, musicInfo) => {
      const mid = String(musicInfo?.songmid || musicInfo?.id || songmid || '')
      return await qmcResolveTx(mid, quality)
    },
  },

  // === 备用接口: 落月v2（api.vkeys.cn/v2/music/tencent/geturl） ===
  {
    name: '落月v2',
    fetch: async (songmid, quality, musicInfo) => {
      const mid = String(musicInfo?.songmid || musicInfo?.id || songmid || '')
      return await vkeysResolveTx('v2', mid, quality)
    },
  },

  // === 备用接口: 落月v3（api.vkeys.cn/music/tencent/song/link） ===
  {
    name: '落月v3',
    fetch: async (songmid, quality, musicInfo) => {
      const mid = String(musicInfo?.songmid || musicInfo?.id || songmid || '')
      return await vkeysResolveTx('v3', mid, quality)
    },
  },

  // === 档位降级: Atmos+ 无资源时改用全景声 ===
  // 落月 16 号档位命中率偏低：部分歌曲 v2 只给试听、v3 账号风控，直接判失败会导致整首无法播放。
  // 全景声（13 号）与 Atmos+ 同属 QQ 空间音频，降一级仍可播放，故放在云记之前先试
  {
    name: '落月v2·全景声降级',
    fetch: async (songmid, quality, musicInfo) => {
      if (quality !== 'atmos_plus') throw new Error('仅用于 Atmos+ 降级')
      const mid = String(musicInfo?.songmid || musicInfo?.id || songmid || '')
      return await vkeysResolveTx('v2', mid, 'atmos')
    },
  },
  {
    name: '落月v3·全景声降级',
    fetch: async (songmid, quality, musicInfo) => {
      if (quality !== 'atmos_plus') throw new Error('仅用于 Atmos+ 降级')
      const mid = String(musicInfo?.songmid || musicInfo?.id || songmid || '')
      return await vkeysResolveTx('v3', mid, 'atmos')
    },
  },

  // === 兜底1: 云记（海堂） music/resolve-url（主备双线路） ===
  {
    name: '云记QQ(海堂)',
    fetch: async (songmid, quality, musicInfo) => {
      const mid = String(musicInfo?.songmid || musicInfo?.id || songmid || '')
      if (!mid) throw new Error('云记QQ: 缺少歌曲ID')
      const level = HTS_TX_LEVEL[quality]
      if (!level) throw new Error('云记QQ: 不支持音质 ' + quality)
      return await htsResolveUrl('tx', mid, level)
    },
  },

  // === 兜底2: baimusic QQ（原主接口） ===
  {
    name: 'baimusic QQ',
    fetch: async (songmid, quality, musicInfo) => {
      const mid = String(musicInfo?.songmid ?? '')
      if (!mid) throw new Error('baimusic QQ: 缺少歌曲ID')
      const q = quality === 'hires' ? 'flac24bit' : quality
      const plain = JSON.stringify({ mid: mid, quality: q })
      const enc = _magicAesEncrypt(plain)
      const sig = _hmacSha256Hex(_HMAC_KEY, _utf8Encode(enc))
      const res = await httpFetch('http://106.55.0.102/baimusic/qqhoturl.php', {
        method: 'POST', timeout: 15000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 15; V2453A Build/AP3A.240905.015.A2_V000L1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.7390.5 Mobile Safari/537.36',
          'Accept': '*/*',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Content-Type': 'application/octet-stream',
          'X-Sig': sig,
        },
        body: enc,
      })
      const d = res.body
      if (!d || typeof d !== 'object' || !d.d) {
        throw new Error('baimusic QQ: 响应缺少d字段' + (d?.error ? ': ' + d.error : ''))
      }
      const dec = JSON.parse(_rc4Decrypt(d.d))
      if (!dec.url) throw new Error('baimusic QQ: ' + (dec.error || '获取URL失败'))
      return dec.url
    },
  },

  // === 最后兜底: 试听片段（仅 128k） ===
  // 无版权歌曲各后端都只给试听时，返回 RS02 片段至少能出声，避免“获取链接失败”
  {
    name: '落月v2·试听兜底',
    fetch: async (songmid, quality, musicInfo) => {
      if (quality !== '128k') throw new Error('仅用于 128k 兜底')
      const mid = String(musicInfo?.songmid || musicInfo?.id || songmid || '')
      return await vkeysResolveTrial('v2', mid)
    },
  },
]

// ==================== 网易云音乐 后端接口列表（按优先级排列） ====================

const WY_BACKENDS = [

  // === 前端1: ikun音源API（c.wwwweb.top，取自ikun音源v26） ===
  { name: 'ikun网易云', fetch: async (songmid, quality, musicInfo) => {
      const songId = musicInfo?.hash ?? songmid
      const res = await httpFetch('https://c.wwwweb.top/music/url', {
        method: 'POST', timeout: 10000,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'lx-music-request/2.9.0',
          'X-Api-Key': '',
        },
        body: { source: 'wy', musicId: songId, quality: quality },
        follow_max: 5,
      })
      const d = res.body
      if (!d || isNaN(Number(d.code))) throw new Error('ikun网易云: 未知错误')
      if (d.code === 200 && d.url) return d.url
      if (d.code === 403) throw new Error('ikun网易云: 鉴权失败')
      if (d.code === 429) throw new Error('ikun网易云: 请求过速')
      throw new Error('ikun网易云: ' + (d.message || '获取URL失败'))
    },
  },
]

// ==================== 酷我音乐(kw) 后端接口列表（按优先级排列） ====================

// 酷我官方 nmobi 取链接口：br 即音质档位代号，返回的 bitrate 与请求 br 一一对应。
// 加密档（format=mflac，带 ekey）返回 {url,ekey,format}，与 QQ 一样透传 ekey 供客户端解密；
// 明文档（mp3/flac）直接返回可播直链字符串。
const KW_NMOBI_API = 'https://nmobi.kuwo.cn/mobi.s'
const KW_NMOBI_SOURCE = 'kwplayerhd_ar_6.6.6.6_tianbao_T1A_qirui.apk'
const KW_NMOBI_BR = {
  '128k': '128kmp3',
  '320k': '320kmp3',
  flac: '2000kflac',
  flac24bit: '4000kflac',
  hires: '4000kflac',
  atmos: '20201kmflac',
  atmos_plus: '20501kmflac',
  master: '20900kmflac',
}

const kwNmobidResolve = async (rid, quality) => {
  const br = KW_NMOBI_BR[quality]
  if (!br) throw new Error('酷我主接口: 不支持音质 ' + quality)
  if (!rid) throw new Error('酷我主接口: 缺少歌曲ID')
  const api = KW_NMOBI_API + '?f=web&user=0&source=' + encodeURIComponent(KW_NMOBI_SOURCE) +
    '&type=convert_url_with_sign&rid=' + encodeURIComponent(rid) + '&br=' + encodeURIComponent(br)
  const res = await httpFetch(api, {
    method: 'GET', timeout: 15000,
    headers: { 'User-Agent': 'okhttp/4.9.0', 'Accept': 'application/json' },
  })
  const d = res.body
  if (!d || typeof d !== 'object') throw new Error('酷我主接口: 响应不是 JSON（HTTP ' + res.statusCode + '）')
  if (Number(d.code) !== 200) throw new Error('酷我主接口: ' + (d.msg || ('code=' + d.code)))
  const data = d.data && typeof d.data === 'object' ? d.data : null
  if (!data) throw new Error('酷我主接口: 未返回数据')
  const url = typeof data.url === 'string' ? data.url : ''
  if (!/^https?:\/\//i.test(url)) throw new Error('酷我主接口: 未返回播放链接')
  const format = typeof data.format === 'string' ? data.format.toLowerCase() : ''
  const ekey = typeof data.ekey === 'string' ? data.ekey.trim() : ''
  // 加密档（mflac/mgg）：ekey 必带，按 QQ 约定透传 {url,ekey,format}
  if (format === 'mflac' || format === 'mgg' || format === 'mmp4' || ekey) {
    if (!ekey) throw new Error('酷我主接口: 加密档缺少 ekey')
    return { url, ekey, format }
  }
  return url
}

const KW_BACKENDS = [

  // === 后端1: 酷我官方 nmobi 取链主接口（全音质，加密档透传 ekey） ===
  {
    name: '酷我主接口',
    fetch: async (songmid, quality, musicInfo) => {
      const rid = String(musicInfo?.rid || musicInfo?.songId || musicInfo?.songmid || musicInfo?.id || songmid || '').trim()
      return await kwNmobidResolve(rid, quality)
    },
  },

  // === 后端2: 酷我流媒体直链（175.27.166.236:8928，返回二进制音频流，取自酷我流媒体音源） ===
  // 注：该服务器atmos/atmos_plus/master返回200，其他音质返回400，但URL本身即为可播放地址，无需验证
  {
    name: '酷我流媒体',
    fetch: async (songmid, quality, musicInfo) => {
      const level = KW_STREAM_LEVEL_MAP[quality] || 'master'
      const songIdTmp = musicInfo?.songmid || musicInfo?.id || musicInfo?.hash || musicInfo?.songId || musicInfo?.musicId || songmid
      if (!songIdTmp) throw new Error('酷我流媒体: 找不到歌曲ID')
      const songId = String(songIdTmp).trim()
      // 该URL返回二进制音频流，URL本身即为可播放地址，直接返回无需验证
      return 'http://175.27.166.236:8928/kwstream?id=' + encodeURIComponent(songId) + '&level=' + level + '&stream=1'
    },
  },

  // === 后端2: Hello World KW 主API（musicserver.haitangw.cc，取自Hello World 260822） ===
  {
    name: 'HelloWorld KW 主API',
    fetch: async (songmid, quality, musicInfo) => {
      const hash = musicInfo?.hash || musicInfo?.songmid || musicInfo?.rid || musicInfo?.id || songmid
      if (!hash) throw new Error('HelloWorld KW 主API: 找不到歌曲ID')
      const levelMap = { atmos: 'atmos', atmos_plus: 'atmos_plus', master: 'master' }
      const level = levelMap[quality]
      if (!level) throw new Error('HelloWorld KW 主API: 不支持音质')
      const res = await httpFetch('https://musicserver.haitangw.cc/v1/music/resolve-url', {
        method: 'POST', timeout: 10000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: { source: 'kw', rid: hash, level: level },
      })
      const d = res.body
      if (d?.data?.url) return d.data.url
      throw new Error('HelloWorld KW 主API: 无数据')
    },
  },

  // === 后端3: Hello World KW 备用API（c.wwwweb.top，取自Hello World 260822，与WY同源） ===
  {
    name: 'HelloWorld KW 备用API',
    fetch: async (songmid, quality, musicInfo) => {
      const hash = musicInfo?.hash || musicInfo?.songmid || musicInfo?.rid || musicInfo?.id || songmid
      if (!hash) throw new Error('HelloWorld KW 备用API: 找不到歌曲ID')
      const qMap = { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit', hires: 'hires' }
      const q = qMap[quality]
      if (!q) throw new Error('HelloWorld KW 备用API: 不支持音质')
      const res = await httpFetch('https://c.wwwweb.top/music/url', {
        method: 'POST', timeout: 10000,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'lx-music-desktop/2.10.1',
          'X-Api-Key': '',
        },
        body: { source: 'kw', musicId: hash, quality: q },
        follow_max: 5,
      })
      const d = res.body
      if (!d || isNaN(Number(d.code))) throw new Error('HelloWorld KW 备用API: 未知错误')
      if (d.code === 200 && d.url) return d.url
      if (d.code === 403) throw new Error('HelloWorld KW 备用API: 鉴权失败')
      if (d.code === 429) throw new Error('HelloWorld KW 备用API: 请求过速')
      throw new Error('HelloWorld KW 备用API: ' + (d.message || '获取URL失败'))
    },
  },
]

// ==================== 酷狗音乐(kg) 后端接口列表（按优先级排列） ====================

const KG_BACKENDS = [

  // === 后端1: 海堂KG（musicserver.haitangw.cc，取自Hello World 260822，POST请求） ===
  {
    name: '海堂KG',
    fetch: async (songmid, quality, musicInfo) => {
      const hash = musicInfo?.hash || musicInfo?.songmid || musicInfo?.id || songmid
      if (!hash) throw new Error('海堂KG: 找不到歌曲ID')
      const levelMap = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless', hires: 'hires', atmos: 'atmos', master: 'clear' }
      const level = levelMap[quality]
      if (!level) throw new Error('海堂KG: 不支持音质')
      const res = await httpFetch('https://musicserver.haitangw.cc/v1/music/resolve-url', {
        method: 'POST', timeout: 10000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: { source: 'kg', rid: hash, level: level },
      })
      const d = res.body
      if (d?.data?.url) return d.data.url
      throw new Error('海堂KG: 无数据')
    },
  },

  // === 后端2: 白姬KG（103.79.184.97，取自Hello World 260822） ===
  {
    name: '白姬KG',
    fetch: async (songmid, quality, musicInfo) => {
      const id = musicInfo?.hash || musicInfo?.songmid || musicInfo?.id || songmid
      if (!id) throw new Error('白姬KG: 找不到歌曲ID')
      const qMap = { '128k': '128k', '320k': '320k', flac: 'flac' }
      const q = qMap[quality]
      if (!q) throw new Error('白姬KG: 不支持音质')
      const url = 'http://103.79.184.97/api/music/url?source=kg&songId={id}&quality={quality}&key=MOLAN-BAIJI'
        .replace('{id}', encodeURIComponent(id))
        .replace('{quality}', encodeURIComponent(q))
      const res = await httpFetch(url, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', 'X-Card-Key': 'MOLAN-BAIJI' },
      })
      const d = res.body
      if (d && d.url) return d.url
      if (d && d.data && d.data.url) return d.data.url
      throw new Error('白姬KG: 无数据')
    },
  },

  // === 后端3: 星海KG（yy1.zddyr.top 主域 / yy.zddyr.top 备域，需 X-Token） ===
  {
    name: '星海KG',
    fetch: async (songmid, quality, musicInfo) => {
      const id = musicInfo?.hash || musicInfo?.songmid || musicInfo?.id || songmid
      if (!id) throw new Error('星海KG: 找不到歌曲ID')
      const qMap = { '128k': '128k', '320k': '320k', flac: 'flac', hires: 'hires', atmos: 'atmos', master: 'master' }
      const q = qMap[quality]
      if (!q) throw new Error('星海KG: 不支持音质')
      const hash = String(musicInfo?.hash || id)
      const res = await xhApiGet({
        source: 'kg',
        quality: q,
        songmid: String(id),
        albumId: musicInfo?.albumId || '',
        mainHash: hash,
        hash: hash,
      })
      const d = xhApiData(res, '星海KG')
      if (d.url) return d.url
      if (d.data && d.data.url) return d.data.url
      throw new Error('星海KG: 无数据')
    },
  },
]

// ==================== 咪咕音乐(mg) 后端接口列表（按优先级排列） ====================

// 官方 v2.4（提取自用户提供的栖弦 Dev1.1.2）：songId 是咪咕内部 ID，成功码为字符串 000000。
const MG_OFFICIAL_API = 'https://app.c.nf.migu.cn/MIGUM2.0/strategy/listen-url/v2.4'
const MG_OFFICIAL_UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'

const mgExtractPlayUrl = (obj, depth = 0) => {
  if (depth > 6 || obj == null) return ''
  if (typeof obj === 'string') return /^https?:\/\//i.test(obj.trim()) ? obj.trim() : ''
  if (typeof obj !== 'object') return ''
  const keys = ['playUrl', 'url', 'musicUrl', 'play_url', 'src']
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      const u = mgExtractPlayUrl(obj[key], depth + 1)
      if (u) return u
    }
  }
  return ''
}

const mgOfficialRequest = async (songId, toneFlag) => {
  let aversionid = ''
  for (let i = 0; i < 32; i++) aversionid += Math.floor(Math.random() * 16).toString(16)
  const api = MG_OFFICIAL_API + '?netType=01&resourceType=E&songId=' + encodeURIComponent(songId) + '&toneFlag=' + toneFlag
  const res = await httpFetch(api, {
    method: 'GET', timeout: 8000,
    headers: {
      'User-Agent': MG_OFFICIAL_UA,
      'channel': '014000D',
      'token': '',
      'aversionid': aversionid,
    },
  })
  const d = res.body
  if (d && String(d.code) === '000000') {
    const url = mgExtractPlayUrl(d.data) || mgExtractPlayUrl(d)
    if (url) return url
  }
  const msg = d && d.data && d.data.dialogInfo && d.data.dialogInfo.text
  throw new Error('官方v2.4 ' + toneFlag + ': ' + (msg || (d && d.info) || ('未返回播放地址（code=' + (d && d.code) + '）')))
}

const MG_BACKENDS = [
  // === 主接口：咪咕官方 listen-url v2.4，HQ 失败再取 PQ，随后按面板音质拼路径 ===
  {
    name: '咪咕官方v2.4',
    fetch: async (songmid, quality, musicInfo) => {
      const rawId = musicInfo?.id || musicInfo?.songId || musicInfo?.songmid || songmid || ''
      const songId = String(rawId).replace(/^mg_/, '')
      if (!songId) throw new Error('官方v2.4: 缺少songId')
      let rawUrl = ''
      try { rawUrl = await mgOfficialRequest(songId, 'HQ') }
      catch (e) { rawUrl = await mgOfficialRequest(songId, 'PQ') }
      return await resolveMiguUrl(rawUrl, quality)
    },
  },

  // === 备用1：星海固定取 128k 标准基础链，再拼高音质 ===
  {
    name: '星海咪咕',
    fetch: async (songmid, quality, musicInfo) => {
      const rid = String(musicInfo?.songmid || musicInfo?.id || songmid || '').replace(/^mg_/, '')
      if (!rid) throw new Error('星海咪咕: 缺少歌曲ID')
      const res = await xhApiGet({
        source: 'migu',
        name: musicInfo?.name || musicInfo?.title || '',
        singer: musicInfo?.singer || musicInfo?.artist || '',
        songmid: rid,
        interval: musicInfo?.interval || '',
        albumName: musicInfo?.albumName || musicInfo?.album || '',
        quality: '128k',
      })
      const d = xhApiData(res, '星海咪咕')
      const raw = d.url || (d.data && d.data.url) || ''
      if (!raw) throw new Error('星海咪咕: 未返回链接')
      return await resolveMiguUrl(raw, quality)
    },
  },

  // === 备用2：旧云记线路 + 同一套路径拼接 ===
  {
    name: '云记咪咕(海堂)',
    fetch: async (songmid, quality, musicInfo) => {
      const rid = String(musicInfo?.songmid || musicInfo?.id || songmid || '').replace(/^mg_/, '')
      if (!rid) throw new Error('云记咪咕: 缺少歌曲ID')
      const rawUrl = await htsResolveUrl('mg', rid, 'standard')
      return await resolveMiguUrl(rawUrl, quality)
    },
  },
]

// ==================== 汽水音乐(qs) 后端接口列表（对齐星海音乐源 v3.2.19） ====================

// 汽水为抖音加密流：VOD 直链(douyinvod / video/tos)里的音频帧是密文，
// 直接交给播放器会出现大量 AAC 解码错误、放不出声音；只有后端提供的
// 解密代理链（redirect.php?u=... -> /stream?url=...）才会输出可播音频。
// 因此这里只接受代理链，绝不把 source_url 等加密直链返回给播放器；
// 后端仅给加密直链时明确报错，交由上层切换备用域名/线路。
const QS_VOD_RE = /douyinvod|\/video\/tos\//i
const QS_PROXY_RE = /\/lx\/api\/redirect\.php|\/stream\?url=|[?&]u=[A-Za-z0-9+_=-]{16,}/i

const isQsPlayableProxy = (u) => {
  if (typeof u !== 'string' || !/^https?:\/\//i.test(u)) return false
  if (QS_VOD_RE.test(u)) return false
  if (QS_PROXY_RE.test(u)) return true
  const host = (/^https?:\/\/([^/:?#]+)/i.exec(u) || ['', ''])[1]
  return host === XH_PRIMARY_HOST || host === XH_BACKUP_HOST || /(^|\.)zddyr\.top$/i.test(host)
}

const createXinghaiQsBackend = (name, host, allowFallback) => ({
  name: name,
  fetch: async (songmid, quality, musicInfo) => {
    const id = String(musicInfo?.songmid || musicInfo?.id || songmid || '')
    if (!id) throw new Error(name + ': 缺少歌曲ID')
    const params = {
      source: 'qs',
      name: musicInfo?.name || '',
      singer: musicInfo?.singer || '',
      songmid: id,
      interval: musicInfo?.interval || '',
      albumName: musicInfo?.albumName || musicInfo?.album || '',
      quality: quality || '',
    }
    const res = await xhApiGet(params, { host: host, allowFallback: allowFallback })
    const d = xhApiData(res, name)
    const data = (d.data && typeof d.data === 'object') ? d.data : {}
    // 依次取后端给出的解密代理链，顶层字段同样兼容
    const candidates = [data.url, data.stream_url, d.url, d.stream_url]
    let streamUrl = ''
    for (const c of candidates) {
      if (isQsPlayableProxy(c)) { streamUrl = c; break }
    }
    if (!streamUrl) {
      const raw = [].concat(candidates, [data.source_url, d.source_url])
        .find((u) => typeof u === 'string' && /^https?:\/\//i.test(u))
      if (raw && QS_VOD_RE.test(raw)) {
        throw new Error(name + ': 后端仅返回加密直链，缺少解密代理')
      }
      throw new Error(name + ': 未返回可播放的解密代理链接')
    }
    const key = data.key || d.key || ''
    // 对齐星海 v3.2.19：把解密 key 拼到代理链上（已带 key 时不重复追加）
    if (key && !/[?&]key=/.test(streamUrl)) {
      streamUrl += (streamUrl.indexOf('?') !== -1 ? '&' : '?') + 'key=' + encodeURIComponent(key)
    }
    return streamUrl
  },
})

// qishui2.php 主接口：明文档返回直链；加密档（hi_res/spatial）返回 {url, spade_a, kid, format}
// 交给客户端做 CENC 解密。绝不因缺档而静默回退成 best/original。
const QS2_API = 'http://molan.guoyue2010.cn/qishui2.php'
const QS2_QUALITY = {
  '128k': 'Q08',       // higher · 明文 AAC，约 128kbps
  '320k': 'Q06',       // highest · 明文 AAC，约 256kbps（接口最高明文档）
  flac: 'Q02',         // lossless · 明文 FLAC
  master: 'Q01',       // original · 明文母带 WAV
  hires: 'Q04',        // hi_res · 加密 AAC（CENC），需 spade_a
  flac24bit: 'Q04',    // hi_res · 加密 AAC（CENC），需 spade_a
  atmos: 'spatial',    // spatial · 加密 AAC（CENC），需 spade_a（档位名命中 Q05a/Q05b，避免纯 Q05 兜底成 Q01）
  atmos_plus: 'spatial', // atmos_plus 降级成 atmos → spatial
}

// 加密档需要从 qualities[] 中按 actual_code 精确取出 spade_a/kid（顶层无该字段）。
const qs2FindEncryptedMeta = (data, actual) => {
  const list = Array.isArray(data.qualities) ? data.qualities : []
  for (const q of list) {
    if (!q || typeof q.code !== 'string') continue
    if (String(q.code).toUpperCase() !== actual) continue
    return q
  }
  return null
}

const qishui2Resolve = async (id, quality) => {
  const code = QS2_QUALITY[quality]
  if (!code) throw new Error('汽水主接口: 不支持音质 ' + quality)
  if (!id) throw new Error('汽水主接口: 缺少歌曲ID')
  const api = QS2_API + '?id=' + encodeURIComponent(id) + '&quality=' + code
  const res = await httpFetch(api, {
    method: 'GET', timeout: 15000,
    headers: { 'key': 'molan', 'Accept': 'application/json' },
  })
  const d = res.body
  if (!d || typeof d !== 'object') throw new Error('汽水主接口: 响应不是 JSON（HTTP ' + res.statusCode + '）')
  const data = d.data && typeof d.data === 'object' ? d.data : null
  if (Number(d.code) !== 0 || !data) {
    throw new Error('汽水主接口: ' + (d.msg || d.message || ('未返回数据（code=' + d.code + '）')))
  }
  const actual = String(data.actual_code || '').toUpperCase()
  // Q05a/Q05b 是 spatial 的合法子档，Q06a/Q06b 是 highest 明文槽位子档。
  // 档位名 spatial 用实际编号 Q05a/Q05b 命中；编号请求只接受自身或同槽 a/b 子档；
  // Q02 请求不得接受 Q01 best 兜底。
  const exact = code === 'spatial'
    ? /^Q05[ab]?$/i.test(actual)
    : (actual === code || (new RegExp('^' + code + '[ab]?$', 'i')).test(actual))
  if (!exact) throw new Error('汽水主接口: 请求 ' + code + ' 实际返回 ' + (actual || '未知档位'))

  const url = typeof data.url === 'string' ? data.url : ''
  if (!/^https?:\/\//i.test(url)) throw new Error('汽水主接口: 未返回播放链接')

  // 明文档：直接返回可播直链字符串（沿用既有契约）
  if (data.encrypted === false && data.playable === true) return url

  // 加密档（hi_res/spatial）：返回带 spade_a 的对象，交给客户端 CENC 解密。
  // spade_a 与音频必须来自同一次响应，按 actual_code 精确定位，绝不跨档取用。
  if (data.encrypted === true || data.playable === false) {
    const meta = qs2FindEncryptedMeta(data, actual)
    const spadeA = meta && typeof meta.spade_a === 'string' ? meta.spade_a.trim() : ''
    if (!spadeA) throw new Error('汽水主接口: 加密档 ' + actual + ' 缺少 spade_a，无法解密')
    const vtype = meta && typeof meta.vtype === 'string' ? meta.vtype.toLowerCase() : 'm4a'
    const result = { url, spade_a: spadeA, format: vtype }
    if (meta && typeof meta.kid === 'string' && meta.kid) result.kid = meta.kid
    return result
  }

  throw new Error('汽水主接口: 档位状态异常（encrypted=' + data.encrypted + ', playable=' + data.playable + '）')
}

const QS2_BACKEND = {
  name: '汽水明文主接口',
  fetch: async (songmid, quality, musicInfo) => {
    const id = String(musicInfo?.songmid || musicInfo?.id || songmid || '')
    return await qishui2Resolve(id, quality)
  },
}

const QS_BACKENDS = [
  QS2_BACKEND,
  createXinghaiQsBackend('星海汽水主线路', XH_PRIMARY_HOST, true),    // 主域，失败自动切备域
  createXinghaiQsBackend('星海汽水备用线路', XH_BACKUP_HOST, false),   // 备域直连，不再回退
]

// ==================== JOOX 音源（joox）后端接口 ====================

// 自建 JOOX 解析接口：需带 X-API-key，返回 { ok, servers, items:[{filename,vkey,urls}] }。
// items[].urls 是已拼好签名参数(vkey/hdnts)的完整直链，可直接播放，优先取用；
// servers + filename + vkey 仅在 urls 缺失时兜底。
// 服务端音质白名单为 128k/320k/flac/hires/atmos/master，不开放 atmos_plus；
// flac24bit 在此映射到 hires。
const JOOX_API = 'http://molan.guoyue2010.cn/joox_express.php'
const JOOX_API_KEY = 'molan'
const JOOX_QUALITY = {
  '128k': '128k',
  '320k': '320k',
  flac: 'flac',
  flac24bit: 'hires',
  hires: 'hires',
  atmos: 'atmos',
  master: 'master',
}

const jooxParseUrl = (d) => {
  const items = Array.isArray(d.items) ? d.items : []
  for (const it of items) {
    if (!it || typeof it !== 'object') continue
    const urls = Array.isArray(it.urls) ? it.urls : []
    for (const u of urls) {
      if (typeof u === 'string' && /^https?:\/\//i.test(u)) return u
    }
    const filename = typeof it.filename === 'string' ? it.filename : ''
    const vkey = typeof it.vkey === 'string' ? it.vkey : ''
    const servers = Array.isArray(d.servers) ? d.servers : []
    if (filename && vkey) {
      for (const srv of servers) {
        if (typeof srv === 'string' && /^https?:\/\//i.test(srv)) {
          return srv.replace(/\/+$/, '') + '/' + filename + '?vkey=' + vkey
        }
      }
    }
  }
  return ''
}

const JOOX_BACKENDS = [
  {
    name: 'JOOX解析接口',
    fetch: async (songmid, quality, musicInfo) => {
      const id = String(musicInfo?.songmid || musicInfo?.id || songmid || '')
      if (!id) throw new Error('JOOX解析接口: 缺少歌曲ID')
      const q = JOOX_QUALITY[quality] || quality || '320k'
      const url = JOOX_API + '?quality=' + encodeURIComponent(q) + '&mid=' + encodeURIComponent(id)
      const res = await httpFetch(url, {
        method: 'GET', timeout: 15000,
        headers: { 'X-API-key': JOOX_API_KEY },
      })
      const d = res.body
      if (res.statusCode === 401) throw new Error('JOOX解析接口: API-Key 无效')
      if (!d || typeof d !== 'object') {
        throw new Error('JOOX解析接口: 响应格式异常(HTTP ' + res.statusCode + ')')
      }
      if (d.ok === false || (d.error && !Array.isArray(d.items))) {
        throw new Error('JOOX解析接口: ' + (d.error || '未返回数据'))
      }
      const playUrl = jooxParseUrl(d)
      if (!playUrl) throw new Error('JOOX解析接口: 未返回播放链接')
      return playUrl
    },
  },
]

// ==================== URL 缓存 + 限流（仿照云记） ====================

const URL_CACHE = new Map()      // key -> { url, expire }
const INFLIGHT = new Map()       // key -> Promise，同一首歌并发请求合并
const requestTimeList = []       // 滑动窗口内的请求时间戳

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// 滑动窗口限流：窗口已满时先排队等待，等待超过上限才抛错（云记策略为直接抛错，这里加了短排队提升体验）
const acquireRateSlot = async () => {
  const deadline = Date.now() + RATE_LIMIT_MAX_WAIT
  for (;;) {
    const now = Date.now()
    while (requestTimeList.length > 0 && now - requestTimeList[0] >= RATE_LIMIT_WINDOW) {
      requestTimeList.shift()
    }
    if (requestTimeList.length < RATE_LIMIT_MAX) {
      requestTimeList.push(now)
      return
    }
    const wait = RATE_LIMIT_WINDOW - (now - requestTimeList[0]) + 10
    if (Date.now() + wait > deadline) {
      throw new Error('请求过于频繁，限制' + RATE_LIMIT_MAX + '次/' + (RATE_LIMIT_WINDOW / 1000) + '秒，请稍后重试')
    }
    DEBUGLog('[限流] 窗口已满，等待', wait, 'ms')
    await sleep(wait)
  }
}

const pruneCache = () => {
  const now = Date.now()
  for (const [key, val] of URL_CACHE) {
    if (val.expire <= now) URL_CACHE.delete(key)
  }
  while (URL_CACHE.size > CACHE_MAX_ENTRIES) {
    const oldest = URL_CACHE.keys().next()
    if (oldest.done) break
    URL_CACHE.delete(oldest.value)
  }
}

const withUrlCache = async (cacheKey, loader) => {
  const now = Date.now()
  const cached = URL_CACHE.get(cacheKey)
  if (cached) {
    if (cached.expire > now) {
      DEBUGLog('[缓存命中]', cacheKey, '剩余', Math.round((cached.expire - now) / 1000) + 's')
      return cached.url
    }
    URL_CACHE.delete(cacheKey)
  }

  const pending = INFLIGHT.get(cacheKey)
  if (pending) {
    DEBUGLog('[合并请求]', cacheKey)
    return pending
  }

  const task = (async () => {
    await acquireRateSlot()          // 仅缓存未命中时占用限流额度
    const url = await loader()
    URL_CACHE.set(cacheKey, { url: url, expire: Date.now() + CACHE_TTL })
    if (URL_CACHE.size > CACHE_MAX_ENTRIES) pruneCache()
    return url
  })()

  INFLIGHT.set(cacheKey, task)
  try {
    return await task
  } finally {
    INFLIGHT.delete(cacheKey)
  }
}

// ==================== 获取音乐URL（缓存 + 限流 + 多后端轮询） ====================

const handleGetMusicUrl = async (source, musicInfo, quality) => {
  const songId = source === 'kg'
    ? (musicInfo?.hash || musicInfo?.songmid || musicInfo?.id)
    : source === 'kw'
      ? (musicInfo?.rid || musicInfo?.songmid || musicInfo?.hash || musicInfo?.id)
      : (musicInfo?.songmid || musicInfo?.hash || musicInfo?.id)
  if (!songId) throw new Error('无法获取歌曲ID')

  let backends = {
    tx: TX_BACKENDS,
    wy: WY_BACKENDS,
    kw: KW_BACKENDS,
    kg: KG_BACKENDS,
    mg: MG_BACKENDS,
    qs: QS_BACKENDS,
    sd: QS_BACKENDS,
    joox: JOOX_BACKENDS,
  }[source]

  if (!backends) throw new Error('未知音源: ' + source)

  // 酷我音乐：nmobi 主接口支持全音质。普通音质降级时跳过只对高音质有效的"酷我流媒体"后端。
  if (source === 'kw' && !['atmos', 'atmos_plus', 'master'].includes(quality)) {
    backends = backends.filter((b) => b.name !== '酷我流媒体')
  }

  const cacheKey = source + '-' + songId + '-' + quality

  const url = await withUrlCache(cacheKey, async () => {
    const errors = []

    for (const backend of backends) {
      try {
        console.log('[' + source + '] 尝试后端: ' + backend.name + ' ID: ' + songId + ' 音质: ' + quality)
        const got = await backend.fetch(songId, quality, musicInfo)
        if (got) {
          console.log('[' + source + '] ' + backend.name + ' 成功')
          return got
        }
      } catch (e) {
        errors.push(backend.name + ': ' + e.message)
        console.log('[' + source + '] ' + backend.name + ' 失败: ' + e.message)
      }
    }

    throw new Error('所有后端均失败（共' + backends.length + '个）\n' + errors.join('\n'))
  })

  return url
}

// ==================== 注册请求事件 ====================

on(EVENT_NAMES.request, ({ action, source, info }) => {
  switch (action) {
    case 'musicUrl':
      return handleGetMusicUrl(source, info.musicInfo, info.type)
        .then((data) => Promise.resolve(data))
        .catch((err) => Promise.reject(err))
    default:
      return Promise.reject('action not support: ' + action)
  }
})

// ==================== 初始化音源 ====================

const musicSources = {}
MUSIC_SOURCE.forEach((item) => {
  const nameMap = {
    tx: 'QQ音乐',
    wy: '网易云音乐',
    kw: '酷我音乐',
    kg: '酷狗音乐',
    mg: '咪咕音乐',
    qs: '汽水音乐',
    sd: '汽水音乐',
    joox: 'JOOX音乐',
  }
  musicSources[item] = {
    name: nameMap[item] || item,
    type: 'music',
    actions: ['musicUrl'],
    qualitys: MUSIC_QUALITY[item],
  }
})

send(EVENT_NAMES.inited, {
  status: true,
  openDevTools: false,
  sources: musicSources,
})

console.log('[墨澜聚合音源 v2.4.0] 已加载完成')
console.log('[QQ音乐] 后端数: ' + TX_BACKENDS.length + '（主: QMCv2 / 备: 落月v2/v3）' + ' Cookie: ' + (HAS_TX_COOKIE ? '已配置' : '未配置'))
console.log('[网易云音乐] 后端数: ' + WY_BACKENDS.length + ' Cookie: ' + (HAS_WY_COOKIE ? '已配置' : '未配置'))
console.log('[酷我音乐] 后端数: ' + KW_BACKENDS.length + '（主: 官方nmobi / 加密档透传ekey）')
console.log('[酷狗音乐] 后端数: ' + KG_BACKENDS.length)
console.log('[咪咕音乐] 后端数: ' + MG_BACKENDS.length + '（主: 官方v2.4 / 高音质路径拼接）')
console.log('[汽水音乐] 后端数: ' + QS_BACKENDS.length + '（主: 明文直链/加密档透传spade_a / 代号 qs、sd）')
console.log('[JOOX音乐] 后端数: ' + JOOX_BACKENDS.length)
console.log('[缓存/限流] 缓存 ' + (CACHE_TTL / 60000) + ' 分钟 | 限流 ' + RATE_LIMIT_MAX + ' 次/' + (RATE_LIMIT_WINDOW / 1000) + ' 秒')
