// url_features.js
// Cài đặt lại hàm url_features() trong phishing_stacking.py, mô phỏng urllib.parse (Python 3.12+).
// Thứ tự và ý nghĩa 33 đặc trưng phải khớp feature_spec.json. Sau mỗi thay đổi hãy chạy:
//   node tests/test_parity.mjs

export const KEYWORDS = ["login", "signin", "verify", "secure", "account", "update", "bank", "confirm",
  "password", "paypal", "webscr", "ebay", "apple", "microsoft", "amazon"];
const COMMON_TLD = new Set(["com", "org", "net", "edu", "gov", "co", "io", "uk", "de", "jp", "cn", "in",
  "ru", "br", "fr", "au", "ca", "info"]);
const IPV4 = /^\p{Nd}{1,3}(\.\p{Nd}{1,3}){3}$/u;
const USES_PARAMS = new Set(["", "ftp", "hdl", "prospero", "http", "imap", "https", "shttp", "rtsp",
  "rtspu", "sip", "sips", "mms", "sftp", "tel"]);

// Python str.strip() / str.isdigit() / str.isalpha() (xấp xỉ theo Unicode)
const PY_WS = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const PY_STRIP = new RegExp(`^[${PY_WS}]+|[${PY_WS}]+$`, "g");
const IS_DIGIT = /^[\p{Nd}\u00b2\u00b3\u00b9\u2070\u2074-\u2079\u2080-\u2089\u2460-\u2468\u2474-\u247c\u2488-\u2490\u24ea\u24f5-\u24fd\u24ff\u2776-\u277e\u2780-\u2788\u278a-\u2792]$/u;
const IS_ALPHA = /^\p{L}$/u;

class UrlValueError extends Error {}

function cp(s) { return Array.from(s); }            // tách theo code point như Python
function count(s, ch) { return s.split(ch).length - 1; }

function entropy(s) {
  const chars = cp(s);
  if (chars.length === 0) return 0.0;
  const n = chars.length;
  const m = new Map();
  for (const c of chars) m.set(c, (m.get(c) || 0) + 1);
  let sum = 0;
  for (const c of m.values()) sum += (c / n) * Math.log2(c / n);
  return -sum;
}

function validIPv4Part(s) {
  const parts = s.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^[0-9]{1,3}$/.test(p) && Number(p) <= 255 && !(p.length > 1 && p[0] === "0"));
}

function validIPv6(addr) {
  let a = addr;
  const pct = a.indexOf("%");
  if (pct >= 0) {
    const zone = a.slice(pct + 1);
    if (!zone || zone.includes("/")) return false;
    a = a.slice(0, pct);
  }
  if (!a.includes(":")) return false;
  let parts = a.split(":");
  let need = 8;
  const last = parts[parts.length - 1];
  if (last.includes(".")) {
    if (!validIPv4Part(last)) return false;
    parts = parts.slice(0, -1);
    parts.push("0", "0");
  }
  const dbl = a.split("::").length - 1;
  if (dbl > 1 || a.includes(":::")) return false;
  if (dbl === 1) {
    const [l, r] = a.split("::");
    const lp = l ? l.split(":") : [];
    let rp = r ? r.split(":") : [];
    let extra = 0;
    if (rp.length && rp[rp.length - 1].includes(".")) {
      if (!validIPv4Part(rp[rp.length - 1])) return false;
      rp = rp.slice(0, -1); extra = 2;
    }
    if (![...lp, ...rp].every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))) return false;
    return lp.length + rp.length + extra <= need - 1;
  }
  if (parts.length !== need) return false;
  return parts.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
}

function checkBracketedHost(h) {
  if (h.startsWith("v")) {
    if (!/^v[a-fA-F0-9]+\..+$/s.test(h)) throw new UrlValueError(`${h} is not a valid RFC 3986 IPvFuture`);
  } else if (!validIPv6(h)) {
    throw new UrlValueError("invalid IPv6");
  }
}

// Mô phỏng urllib.parse.urlparse; trả về {scheme, netloc, path, query}
function urlparse(url) {
  url = url.replace(/^[\x00-\x20]+/, "").replace(/[\t\r\n]/g, "");
  let scheme = "";
  let rest = url;
  const i = url.indexOf(":");
  if (i > 0 && /^[A-Za-z]/.test(url[0])) {
    if (/^[A-Za-z0-9+\-.]*$/.test(url.slice(0, i))) {
      scheme = url.slice(0, i).toLowerCase();
      rest = url.slice(i + 1);
    }
  }
  let netloc = "";
  if (rest.slice(0, 2) === "//") {
    let delim = rest.length;
    for (const c of "/?#") {
      const w = rest.indexOf(c, 2);
      if (w >= 0) delim = Math.min(delim, w);
    }
    netloc = rest.slice(2, delim);
    rest = rest.slice(delim);
    if ((netloc.includes("[") && !netloc.includes("]")) || (netloc.includes("]") && !netloc.includes("["))) {
      throw new UrlValueError("Invalid IPv6 URL");
    }
    if (netloc.includes("[") && netloc.includes("]")) {
      const b = netloc.slice(netloc.indexOf("[") + 1);
      checkBracketedHost(b.slice(0, b.indexOf("]")));
    }
  }
  let h = rest.indexOf("#");
  if (h >= 0) rest = rest.slice(0, h);
  let query = "";
  const q = rest.indexOf("?");
  if (q >= 0) { query = rest.slice(q + 1); rest = rest.slice(0, q); }
  let path = rest;
  if (USES_PARAMS.has(scheme) && path.includes(";")) {
    let j;
    if (path.includes("/")) {
      j = path.indexOf(";", path.lastIndexOf("/"));
      if (j >= 0) path = path.slice(0, j);
    } else {
      j = path.indexOf(";");
      path = path.slice(0, j);
    }
  }
  return { scheme, netloc, path, query };
}

function hostInfo(netloc) {
  const at = netloc.lastIndexOf("@");
  const hostinfo = at >= 0 ? netloc.slice(at + 1) : netloc;
  let hostname, port;
  const ob = hostinfo.indexOf("[");
  if (ob >= 0) {
    const br = hostinfo.slice(ob + 1);
    const cb = br.indexOf("]");
    hostname = cb >= 0 ? br.slice(0, cb) : br;
    const after = cb >= 0 ? br.slice(cb + 1) : "";
    const c = after.indexOf(":");
    port = c >= 0 ? after.slice(c + 1) : "";
  } else {
    const c = hostinfo.indexOf(":");
    hostname = c >= 0 ? hostinfo.slice(0, c) : hostinfo;
    port = c >= 0 ? hostinfo.slice(c + 1) : "";
  }
  return [hostname, port || null];
}

function hasPort(netloc) {
  const port = hostInfo(netloc)[1];
  if (port === null) return 0;
  if (!/^[0-9]+$/.test(port)) return 0;      // Python ném ValueError -> has_port = 0
  return Number(port) <= 65535 ? 1 : 0;
}

// Khớp canonical_url() trong export_onnx.py: luôn có scheme và có "/" gốc.
export function canonicalUrl(url) {
  let s = String(url).replace(PY_STRIP, "");
  if (!/^[a-z][a-z0-9+.\-]*:\/\//i.test(s)) s = "https://" + s;
  const m = /^[a-z][a-z0-9+.\-]*:\/\/[^/?#]*/i.exec(s);
  if (m && (m[0].length === s.length || "?#".includes(s[m[0].length]))) {
    s = s.slice(0, m[0].length) + "/" + s.slice(m[0].length);
  }
  return s;
}

export function urlFeatures(url) {
  const u = String(url).replace(PY_STRIP, "");
  const full = u.includes("://") ? u : "http://" + u;
  let host, path, query, scheme, port;
  try {
    const p = urlparse(full);
    const hn = hostInfo(p.netloc)[0];
    host = hn ? hn.toLowerCase() : "";
    path = p.path; query = p.query; scheme = p.scheme.toLowerCase();
    port = hasPort(p.netloc);
  } catch (e) {
    if (!(e instanceof UrlValueError)) throw e;
    host = ""; path = ""; query = ""; scheme = "http"; port = 0;
  }
  const low = u.toLowerCase();
  const uc = cp(u);
  const n = Math.max(uc.length, 1);
  const labels = host.split(".").filter((l) => l);
  const isIp = (IPV4.test(host) || host.includes(":")) ? 1 : 0;
  const tld = labels.length && !isIp ? labels[labels.length - 1] : "";
  let nDigits = 0, nLetters = 0;
  for (const ch of uc) {
    if (IS_DIGIT.test(ch)) nDigits++;
    if (IS_ALPHA.test(ch)) nLetters++;
  }
  const nSpecial = n - nDigits - nLetters;
  const segs = path.split("/").filter((s) => s);
  const len = (s) => cp(s).length;
  return [
    uc.length, len(host), len(path), len(query),
    count(host, "."), count(host, "-"), count(u, "-"), count(u, "_"), count(u, "/"), count(u, "@"),
    count(u, "?"), count(u, "&"), count(u, "="), count(u, "%"),
    nDigits, nDigits / n, nLetters / n, nSpecial / n,
    isIp ? 0 : Math.max(labels.length - 2, 0), isIp, scheme === "https" ? 1 : 0,
    host.includes("xn--") ? 1 : 0, port,
    len(tld), COMMON_TLD.has(tld) ? 1 : 0,
    entropy(u), entropy(host), labels.reduce((m, l) => Math.max(m, len(l)), 0),
    KEYWORDS.reduce((s, k) => s + count(low, k), 0), KEYWORDS.some((k) => host.includes(k)) ? 1 : 0,
    segs.length, query ? query.split("&").length : 0, path.includes("//") ? 1 : 0,
  ];
}
