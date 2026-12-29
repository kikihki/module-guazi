// 瓜子影视 module — same host interface as the Hongguo module:
// manifest.json + main.js, categories / catalogPage / search / detail /
// resolveMedia / suggestions / recommendations / rankings / cover / metadata.
//
// Ported from the user's Python TVBox/AVBox source (GuaziApi + Spider):
// device sign-in (signIn, signUp only for a never-registered device id,
// then signIn again with the SAME uid — never mint new uids to dodge the
// sign-up rate limit), CategoryList / GetChoiceList / GetModuleList for
// catalog, GetConditionList for search, GetVodInfo + GetOnePlayList for
// detail, and vurlDetail for the signed m3u8. Playback CDN checks the UA:
// it must be the App UA with no Referer, otherwise it 302s to a dead page.

const siteBaseUrl = "https://gz.app";
// HTTPS only: API requests carry the device token, so no plaintext
// http:// fallback host may ever be tried.
const apiHosts = [
  "https://api.bp7kprw.com/Pc",
  "https://sdapi.cfxyr5z.com/Pc",
  "https://api.yamkxn4.com/Pc",
];
const appVersion = "1.0.5.0";
const appCode = "QZ001";
const phoneType = 12;
const playerUserAgent = "Dart/3.11 (dart:io)";
const mediaScheme = "guazi://";
const numericIdPattern = /^[0-9]{1,32}$/;
const deviceUidPattern = /^[0-9a-f]{16}$/i;
const minuteMs = 60 * 1000;
// Versioned cache keys: the pre-v2 "auth"/"apiHost" entries are never
// read again (a v1 apiHost may be the removed plaintext http host, and
// its token was sent over that host).
const authCacheKey = "auth:v2";
const apiHostCacheKey = "apiHost:v2";
const apiHostTtlMs = 12 * 60 * minuteMs;
const pageSize = 20;
const rankingBoards = { "guazi-hot": "home" };

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return "";
}

function mapString(row, ...keys) {
  if (!isRecord(row)) {
    return "";
  }
  for (const key of keys) {
    const value = firstNonEmpty(row[key]);
    if (value !== "") {
      return value;
    }
  }
  return "";
}

function anyList(value) {
  return Array.isArray(value) ? value : [];
}

function truncate(text, limit) {
  const chars = Array.from(String(text || ""));
  return chars.length > limit ? chars.slice(0, limit).join("") : String(text || "");
}

function runeCount(text) {
  return Array.from(String(text || "")).length;
}

function parseInteger(text) {
  const value = parseInt(String(text || "").replace(/[^0-9-]/g, ""), 10);
  return Number.isNaN(value) ? 0 : value;
}

// Quality labels -> vertical resolution. "4K" is 2160 (not 4),
// "3840x2160" is its height 2160 (not 38402160), and a plain number
// only counts inside a sane range, so stray digits in a name field
// (episode numbers, years concatenated with other digits) yield 0.
function parseQuality(text) {
  const value = String(text || "").trim();
  const inRange = (height) => (height >= 144 && height <= 4320 ? height : 0);
  const dimensions = /(\d{3,5})\s*[x×*]\s*(\d{3,5})/i.exec(value);
  if (dimensions) {
    return inRange(parseInt(dimensions[2], 10));
  }
  const kLabel = /(?:^|[^0-9])([248])\s*K(?:[^0-9A-Za-z]|$)/i.exec(value);
  if (kLabel) {
    return { "2": 1440, "4": 2160, "8": 4320 }[kLabel[1]];
  }
  const pLabel = /(\d{3,4})\s*P(?:[^0-9A-Za-z]|$)/i.exec(value);
  if (pLabel) {
    return inRange(parseInt(pLabel[1], 10));
  }
  const plain = /\d+/.exec(value);
  return plain ? inRange(parseInt(plain[0], 10)) : 0;
}

function cacheRead(key) {
  try {
    const raw = host.cacheGet(key);
    return raw === null || raw === undefined ? null : JSON.parse(raw);
  } catch (error) {
    return null;
  }
}

function cacheWrite(key, value, ttlMs) {
  try {
    host.cacheSet(key, JSON.stringify(value), ttlMs);
  } catch (error) {}
}

function sleepMs(ms) {
  if (typeof host.sleep === "function") {
    host.sleep(ms);
  }
}

// ---------- text / cover cleanup (ported from the Python source) ----------

const emojiTailPattern = /[\u{1F000}-\u{1FAFF}\u2600-\u27BF\u2B00-\u2BFF\uFE0F\u200D\u20E3]+.*$/u;
const emojiPattern = /[\u{1F000}-\u{1FAFF}\u2600-\u27BF\u2B00-\u2BFF\uFE0F\u200D\u20E3\u2190-\u21FF\u2300-\u23FF]/gu;

function cleanName(name) {
  const text = String(name || "").trim();
  return text.replace(emojiTailPattern, "").trim() || text;
}

function stripEmoji(text) {
  return String(text || "").replace(emojiPattern, "").replace(/\s{2,}/g, " ").trim();
}

function fixPic(raw) {
  let url = String(raw || "").trim().replace(/\\\//g, "/");
  if (url === "") {
    return "";
  }
  if (url.startsWith("//")) {
    url = "https:" + url;
  } else if (url.startsWith("http://")) {
    url = "https://" + url.slice("http://".length);
  }
  // Dead/blocked image hosts -> the working official image CDN.
  if (url.includes("images.jjawa.com/")) {
    const rest = url.split("images.jjawa.com/")[1];
    return rest.startsWith("admin/")
      ? "https://img.ms39pn.com/cdn-cgi/image/quality=80,height=261/" + rest
      : "https://img2.ms39pn.com/" + rest;
  }
  if (url.includes("images.67c6c7a.com/")) {
    return "https://img2.ms39pn.com/" + url.split("images.67c6c7a.com/")[1];
  }
  return url;
}

function normalizeDate(text) {
  const match = /\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/.exec(String(text || ""));
  if (!match) {
    return "";
  }
  return match[1] + "-" + match[2].padStart(2, "0") + "-" + match[3].padStart(2, "0");
}

function tagList(row) {
  const tags = [];
  const add = (value) => {
    const tag = stripEmoji(String(value || ""));
    if (tag !== "" && runeCount(tag) <= 24 && !tags.includes(tag)) {
      tags.push(tag);
    }
  };
  for (const key of ["videoTag", "vod_class", "class", "type_name", "vod_type"]) {
    const value = isRecord(row) ? row[key] : null;
    if (Array.isArray(value)) {
      value.forEach(add);
    } else if (typeof value === "string") {
      value.split(/[/,，|]/).forEach(add);
    }
    if (tags.length >= 12) {
      break;
    }
  }
  return tags.slice(0, 12);
}

function releaseStatusOf(remark) {
  if (/全集|完结|已完|全\d+集/.test(remark)) {
    return "finished";
  }
  if (/更新|连载|更新至/.test(remark)) {
    return "ongoing";
  }
  return "unknown";
}

// Fill fields the fresh payload lacks from the previously cached drama,
// so a sparse list item never erases richer detail data (cover, intro,
// score, ...) already cached under "drama:<id>".
function mergeCachedDrama(drama, cached) {
  if (!isRecord(cached)) {
    return drama;
  }
  if (drama.title === drama.sourceId && cached.title && cached.title !== drama.sourceId) {
    drama.title = cached.title;
    drama.name = cached.title;
  }
  for (const key of [
    "cover", "coverUrl", "desc", "intro", "remark", "badge", "score",
    "views", "heat", "onlineDate", "year", "area", "actor", "director",
    "totalEpisode", "episodeCount",
  ]) {
    if (!drama[key] && cached[key]) {
      drama[key] = cached[key];
    }
  }
  if (drama.categoryName === "瓜子影视" &&
      cached.categoryName && cached.categoryName !== "瓜子影视") {
    drama.categoryName = cached.categoryName;
  }
  if (drama.releaseStatus === "unknown" &&
      cached.releaseStatus && cached.releaseStatus !== "unknown") {
    drama.releaseStatus = cached.releaseStatus;
  }
  if ((!drama.tags || drama.tags.length === 0) && Array.isArray(cached.tags)) {
    drama.tags = cached.tags;
  }
  if (!drama.badge && drama.remark) {
    drama.badge = drama.remark;
  }
  return drama;
}

function dramaFromItem(item, categoryName, options) {
  if (!isRecord(item)) {
    return null;
  }
  const sourceId = mapString(item, "vod_id");
  if (!numericIdPattern.test(sourceId)) {
    return null;
  }
  const title = truncate(
    cleanName(firstNonEmpty(
      mapString(item, "vod_name", "c_name", "title", "name"),
      mapString(item, "vod_title"),
      sourceId
    )),
    200
  );
  const cover = fixPic(firstNonEmpty(
    mapString(item, "vod_pic", "c_pic", "pic", "vod_picthumb", "pre_video_pic", "cover", "img")
  ));
  const remark = firstNonEmpty(
    mapString(item, "new_continue", "vod_continu", "vod_remarks", "remarks"),
    mapString(item, "vod_title") === title ? "" : mapString(item, "vod_title")
  );
  const intro = firstNonEmpty(mapString(item, "vod_use_content", "vod_content", "content", "desc"));
  const tags = tagList(item);
  const onlineDate = normalizeDate(firstNonEmpty(
    mapString(item, "vod_filmtime", "vod_time", "add_time", "update_time", "vod_addtime")
  ));
  const year = firstNonEmpty(mapString(item, "vod_year"), onlineDate.slice(0, 4));
  const views = firstNonEmpty(
    mapString(item, "vod_hits", "vod_play_count", "play_count", "hits", "views")
  );
  const drama = {
    id: host.dramaId(sourceId),
    source: host.source,
    sourceId,
    title,
    name: title,
    desc: intro,
    intro,
    cover,
    coverUrl: cover,
    categoryName: firstNonEmpty(categoryName, tags[0], "瓜子影视"),
    channelName: "瓜子影视",
    remark,
    badge: firstNonEmpty(remark, year),
    totalEpisode: "",
    episodeCount: "",
    tags,
    releaseStatus: releaseStatusOf(remark),
    score: firstNonEmpty(mapString(item, "vod_scroe", "vod_douban_score", "vod_score", "score")),
    views,
    heat: views,
    onlineDate,
    year,
    area: mapString(item, "vod_area", "area"),
    actor: mapString(item, "vod_actor", "actor"),
    director: firstNonEmpty(mapString(item, "vod_director", "vod_directed", "director")),
  };
  // Callers that merge and write the cache themselves (detail fetch)
  // pass { cache: false }; everyone else merges the old cached drama
  // in first, so this write cannot clobber detail data with a sparse
  // list item.
  if (!options || options.cache !== false) {
    mergeCachedDrama(drama, cacheRead("drama:" + sourceId));
    cacheWrite("drama:" + sourceId, drama, 30 * minuteMs);
  }
  return drama;
}

function dramasFromList(list, categoryName) {
  const items = [];
  const seen = new Set();
  for (const item of anyList(list)) {
    const drama = dramaFromItem(item, categoryName);
    if (drama !== null && !seen.has(drama.sourceId)) {
      seen.add(drama.sourceId);
      items.push(drama);
    }
  }
  return items;
}

// ---------- API client (device sign-in + multi-host POST) ----------

function orderedHosts() {
  const preferred = cacheRead(apiHostCacheKey);
  if (typeof preferred === "string" && apiHosts.includes(preferred)) {
    return [preferred].concat(apiHosts.filter((base) => base !== preferred));
  }
  return apiHosts.slice();
}

function apiError(result, fallback) {
  const code = isRecord(result) ? firstNonEmpty(mapString(result, "code")) : "";
  const msg = isRecord(result) ? firstNonEmpty(mapString(result, "msg", "message")) : "";
  const detail = [code, msg].filter((part) => part !== "").join(" ");
  return new Error(fallback + (detail === "" ? "" : "（" + truncate(detail, 120) + "）"));
}

function resultCode(result) {
  return isRecord(result) ? Number(result.code) : NaN;
}

function postRaw(path, body, token) {
  const payload = JSON.stringify(body || {});
  let lastError = null;
  for (const base of orderedHosts()) {
    const url = base + path;
    const headers = {
      "Content-Type": "application/json",
      "app-ver": appVersion,
      "api-ver": appVersion,
      code: appCode,
      "User-Agent": playerUserAgent,
      Accept: "*/*",
    };
    if (token) {
      headers.token = token;
    }
    let ticket;
    if (typeof host.reserve === "function") {
      try {
        ticket = host.reserve({ url });
      } catch (error) {
        if (error && error.backoff) {
          throw error;
        }
        ticket = undefined;
      }
    }
    let response;
    try {
      response = host.fetch({
        method: "POST",
        url,
        headers,
        body: payload,
        ticket,
        limit: 20 * 1024 * 1024,
        timeoutMs: 15000,
        followRedirects: true,
        anyStatus: true,
      });
    } catch (error) {
      if (error && error.backoff) {
        throw error;
      }
      lastError = error;
      continue;
    }
    const text = isRecord(response) ? response.body : response;
    const status = isRecord(response) && typeof response.status === "number" ? response.status : 200;
    let result = null;
    try {
      result = typeof text === "string" ? JSON.parse(text) : text;
    } catch (error) {
      result = null;
    }
    if (!isRecord(result) || status >= 500) {
      lastError = new Error("瓜子影视接口返回异常（HTTP " + status + "）");
      continue;
    }
    // Only a business success (HTTP 2xx + code 200) earns preferred-host
    // status, and only for a bounded TTL. A parseable 4xx or business
    // error (expired token, unregistered device, ...) is still returned
    // to the caller exactly as before, but must not pin this host as
    // preferred forever.
    if (status >= 200 && status < 300 && resultCode(result) === 200) {
      cacheWrite(apiHostCacheKey, base, apiHostTtlMs);
    }
    return result;
  }
  throw new Error(
    "瓜子影视接口不可达，请检查网络后重试" +
      (lastError ? "：" + truncate(String(lastError.message || lastError), 120) : "")
  );
}

function newDeviceUid() {
  try {
    if (typeof host.randomBytes === "function" && typeof host.hexEncode === "function") {
      const uid = String(host.hexEncode(host.randomBytes(8))).toLowerCase();
      if (deviceUidPattern.test(uid)) {
        return uid;
      }
    }
  } catch (error) {}
  let uid = "";
  while (uid.length < 16) {
    uid += Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, "0");
  }
  return uid.slice(0, 16);
}

function readAuth() {
  const auth = cacheRead(authCacheKey);
  return isRecord(auth) ? auth : {};
}

function loginOnce(force, oldToken) {
  const cached = readAuth();
  if (cached.token && cached.token !== oldToken) {
    return cached;
  }
  if (cached.token && !force) {
    return cached;
  }
  const uid = deviceUidPattern.test(String(cached.uid || ""))
    ? String(cached.uid).toLowerCase()
    : newDeviceUid();
  // Persist the uid before registering, so an interrupted sign-up reuses
  // the same device id instead of registering a fresh one every time.
  cacheWrite(authCacheKey, { uid, token: "", app_user_id: String(cached.app_user_id || "") }, 0);
  const body = { phone_type: phoneType, uid };
  let result = postRaw("/Authentication/Device/signIn", body, "");
  let data = isRecord(result.data) ? result.data : {};
  if (!(resultCode(result) === 200 && data.token)) {
    result = postRaw("/Authentication/Device/signUp", body, "");
    data = isRecord(result.data) ? result.data : {};
    if (!data.token) {
      // Possibly registered elsewhere or sign-up rate-limited: wait, then
      // sign in again with the same uid. Never switch uid here.
      sleepMs(2000);
      const retry = postRaw("/Authentication/Device/signIn", body, "");
      const retryData = isRecord(retry.data) ? retry.data : {};
      if (retryData.token) {
        result = retry;
        data = retryData;
      }
    }
  }
  if (!data.token) {
    throw apiError(result, "瓜子影视设备登录失败");
  }
  const auth = {
    uid,
    token: String(data.token),
    app_user_id: firstNonEmpty(mapString(data, "app_user_id")),
  };
  cacheWrite(authCacheKey, auth, 0);
  return auth;
}

function ensureAuth(force) {
  const cached = readAuth();
  if (cached.token && !force) {
    return cached;
  }
  const oldToken = force ? String(cached.token || "") : "";
  if (typeof host.exclusive === "function") {
    return host.exclusive(() => loginOnce(force, oldToken));
  }
  return loginOnce(force, oldToken);
}

function call(path, body, options) {
  options = options || {};
  let auth = ensureAuth(false);
  let result = postRaw(path, body, auth.token);
  const msg = isRecord(result) ? mapString(result, "msg", "message") : "";
  if (resultCode(result) === 401 || msg.includes("请先登录")) {
    auth = ensureAuth(true);
    result = postRaw(path, body, auth.token);
  }
  if (options.checked !== false && resultCode(result) !== 200) {
    throw apiError(result, "瓜子影视接口暂不可用");
  }
  return result;
}

function listData(result) {
  const data = isRecord(result) && isRecord(result.data) ? result.data : {};
  let list = null;
  for (const key of ["list", "data", "vodList", "vod_list", "items"]) {
    const value = data[key];
    if (Array.isArray(value)) {
      list = value;
      break;
    }
    if (isRecord(value)) {
      for (const innerKey of ["list", "data", "items"]) {
        if (Array.isArray(value[innerKey])) {
          list = value[innerKey];
          break;
        }
      }
      if (list !== null) {
        break;
      }
    }
  }
  const total = parseInteger(firstNonEmpty(
    mapString(data, "total", "total_count", "count", "total_vod_vurl")
  ));
  const size = parseInteger(firstNonEmpty(mapString(data, "pageSize", "page_size", "per_page")));
  return { data, list: list || [], total, pageSize: size > 0 ? size : pageSize };
}

function pagedResult(result, page, categoryName) {
  const parsed = listData(result);
  const items = dramasFromList(parsed.list, categoryName);
  const hasMore = parsed.total > 0
    ? page * parsed.pageSize < parsed.total
    : items.length >= parsed.pageSize;
  return { items, hasMore, warning: "" };
}

// ---------- categories / catalog ----------

function homeGroups() {
  const result = call("/Index/CategoryList", { pid: 1 });
  const data = isRecord(result.data) ? result.data : {};
  return data;
}

function homeItems() {
  const cached = cacheRead("homeItems");
  if (Array.isArray(cached) && cached.length > 0) {
    return cached;
  }
  const data = homeGroups();
  const items = [];
  const seen = new Set();
  const addAll = (list, categoryName) => {
    for (const drama of dramasFromList(list, categoryName)) {
      if (!seen.has(drama.sourceId)) {
        seen.add(drama.sourceId);
        items.push(drama);
      }
    }
  };
  addAll(data.banner, "推荐");
  for (const group of anyList(data.list)) {
    if (isRecord(group)) {
      addAll(group.list, stripEmoji(mapString(group, "type", "name")) || "推荐");
    }
  }
  if (items.length === 0) {
    throw new Error("瓜子影视首页未返回可识别的影视");
  }
  cacheWrite("homeItems", items, 5 * minuteMs);
  return items;
}

function categories(force) {
  if (!force) {
    const cached = cacheRead("categories");
    if (Array.isArray(cached) && cached.length > 1) {
      return cached;
    }
  }
  const items = [{ id: "home", name: "推荐" }];
  const seen = new Set(["home"]);
  const add = (id, name) => {
    const label = stripEmoji(name);
    if (!seen.has(id) && label !== "") {
      seen.add(id);
      items.push({ id, name: label });
    }
  };
  try {
    const result = call("/Index/indexPid", {});
    for (const entry of anyList(result.data)) {
      if (isRecord(entry) && entry.type === "video" && entry.pid) {
        add("pid:" + entry.pid, mapString(entry, "name"));
      }
    }
  } catch (error) {}
  try {
    const data = homeGroups();
    for (const group of anyList(data.list)) {
      if (isRecord(group) && group.show_id) {
        const showPid = firstNonEmpty(mapString(group, "show_pid", "pid"));
        add("show:" + group.show_id + ":" + showPid, mapString(group, "type", "name"));
      }
    }
  } catch (error) {}
  if (items.length > 1) {
    cacheWrite("categories", items, 30 * minuteMs);
  }
  return items;
}

function validCategory(category) {
  return category === "home" ||
    /^pid:[0-9]{1,12}$/.test(String(category || "")) ||
    /^show:[0-9]{1,12}:[0-9]{0,12}$/.test(String(category || ""));
}

function categoryNameOf(category) {
  const cached = cacheRead("categories");
  if (Array.isArray(cached)) {
    const found = cached.find((item) => isRecord(item) && item.id === category);
    if (found) {
      return found.name;
    }
  }
  return category === "home" ? "推荐" : "瓜子影视";
}

function catalogFromGroups(pid, page, categoryName) {
  if (page > 1) {
    return { items: [], hasMore: false, warning: "" };
  }
  const result = call("/Index/CategoryList", { pid: parseInteger(pid) || pid });
  const data = isRecord(result.data) ? result.data : {};
  const items = [];
  const seen = new Set();
  for (const group of anyList(data.list)) {
    if (!isRecord(group)) {
      continue;
    }
    for (const drama of dramasFromList(group.list, categoryName)) {
      if (!seen.has(drama.sourceId)) {
        seen.add(drama.sourceId);
        items.push(drama);
      }
    }
  }
  return { items, hasMore: false, warning: "" };
}

function catalogPage(page, category) {
  page = Math.min(Math.max(parseInt(page, 10) || 1, 1), 10000);
  const key = category === "" || category === undefined || category === null ? "home" : String(category);
  if (!validCategory(key)) {
    throw new Error("未知的瓜子影视分类：" + truncate(key, 40));
  }
  const categoryName = categoryNameOf(key);
  if (key === "home") {
    return { items: page === 1 ? homeItems() : [], hasMore: false, warning: "" };
  }
  if (key.startsWith("show:")) {
    const parts = key.split(":");
    const result = call("/Category/GetModuleList", {
      show_id: parts[1],
      show_pid: parts[2] || "",
      page,
      pageSize,
    });
    return pagedResult(result, page, categoryName);
  }
  const pid = key.slice("pid:".length);
  const result = call(
    "/Category/GetChoiceList",
    { pid, page, pageSize },
    { checked: false }
  );
  const parsed = listData(result);
  // Some categories (e.g. 漫剧) return an empty choice list; their content
  // lives in the CategoryList(pid) groups instead.
  if (parsed.list.length === 0 && parsed.total === 0) {
    const grouped = catalogFromGroups(pid, page, categoryName);
    if (grouped.items.length > 0 || page > 1) {
      return grouped;
    }
    if (resultCode(result) !== 200) {
      throw apiError(result, "瓜子影视分类暂不可用");
    }
    return grouped;
  }
  return pagedResult(result, page, categoryName);
}

// ---------- search / suggestions ----------

function searchKeyword(keyword) {
  const text = String(keyword || "").trim().normalize("NFKC");
  if (text === "" || runeCount(text) > 80 || /\p{Cc}/u.test(text)) {
    throw new Error("请输入 1 至 80 个字符的搜索词");
  }
  return text;
}

function search(page, query) {
  page = Math.min(Math.max(parseInt(page, 10) || 1, 1), 10000);
  const keyword = searchKeyword(query);
  const result = call("/Search/GetConditionList", {
    keywords: keyword,
    area: "",
    year: "",
    column: "",
    sort: "",
    lang: "",
    class: "",
    page,
    pageSize,
  });
  return pagedResult(result, page, "搜索");
}

function collectHotWords(value, out, depth) {
  if (depth > 5 || out.length >= 100) {
    return;
  }
  if (typeof value === "string") {
    const word = value.trim();
    if (word !== "" && runeCount(word) <= 40 && !out.includes(word)) {
      out.push(word);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectHotWords(item, out, depth + 1));
    return;
  }
  if (isRecord(value)) {
    for (const key of ["name", "title", "keyword", "keywords", "word", "vod_name"]) {
      if (typeof value[key] === "string") {
        collectHotWords(value[key], out, depth + 1);
      }
    }
    for (const key of ["list", "data", "items"]) {
      if (value[key] !== undefined) {
        collectHotWords(value[key], out, depth + 1);
      }
    }
  }
}

function suggestions(query) {
  const keyword = searchKeyword(query);
  const cacheKey = "suggest:" + keyword;
  const cached = cacheRead(cacheKey);
  if (Array.isArray(cached)) {
    return cached;
  }
  let hot = cacheRead("hotWords");
  if (!Array.isArray(hot)) {
    hot = [];
    try {
      const result = call("/Search/ShowHots", {}, { checked: false });
      if (resultCode(result) === 200) {
        collectHotWords(result.data, hot, 0);
      }
    } catch (error) {
      hot = [];
    }
    cacheWrite("hotWords", hot, 30 * minuteMs);
  }
  const lower = keyword.toLowerCase();
  const names = hot
    .filter((word) => word.toLowerCase().includes(lower))
    .slice(0, 10);
  cacheWrite(cacheKey, names, 2 * minuteMs);
  return names;
}

// ---------- detail / media ----------

function sourceIdOf(raw) {
  let value = String(raw || "").trim();
  if (value.startsWith(mediaScheme)) {
    value = value.slice(mediaScheme.length);
  }
  const separator = value.lastIndexOf(":");
  if (separator >= 0 && !numericIdPattern.test(value)) {
    value = value.slice(separator + 1).trim();
  }
  if (!numericIdPattern.test(value)) {
    throw new Error("瓜子影视 ID 无效");
  }
  return value;
}

function fetchVodInfo(sourceId) {
  const result = call("/Resource/GetVodInfo", { vod_id: sourceId });
  const data = isRecord(result.data) ? result.data : {};
  const info = isRecord(data.vodInfo) ? data.vodInfo : data;
  // Read the old cached drama before constructing, and keep the
  // constructor from writing the cache: merge once below, then write
  // once, so neither side clobbers the other's richer fields.
  const cached = cacheRead("drama:" + sourceId);
  const drama = dramaFromItem(
    Object.assign({}, info, { vod_id: firstNonEmpty(mapString(info, "vod_id"), sourceId) }),
    "",
    { cache: false }
  );
  if (drama === null || drama.title === sourceId && !isRecord(data.vodInfo)) {
    throw new Error("瓜子影视未返回所请求的影视详情");
  }
  // Detail payloads carry the preferred cover in `pic`, ahead of vod_pic.
  const detailCover = fixPic(firstNonEmpty(mapString(info, "pic", "pre_video_pic")));
  if (detailCover !== "") {
    drama.cover = detailCover;
    drama.coverUrl = detailCover;
  }
  mergeCachedDrama(drama, cached);
  cacheWrite("drama:" + sourceId, drama, 30 * minuteMs);
  return drama;
}

function detail(rawSourceId) {
  const sourceId = sourceIdOf(rawSourceId);
  const cached = cacheRead("detail:" + sourceId);
  if (isRecord(cached) && isRecord(cached.drama) && Array.isArray(cached.chapters) && cached.chapters.length > 0) {
    return cached;
  }
  const drama = fetchVodInfo(sourceId);
  let chapters = [];
  let warning = "";
  try {
    const result = call("/Resource/GetOnePlayList", {
      vod_id: sourceId,
      pageSize: 4000,
      page: 1,
    });
    const data = isRecord(result.data) ? result.data : {};
    const urls = anyList(data.urls).length > 0 ? data.urls : listData(result).list;
    const seen = new Set();
    anyList(urls).forEach((entry, index) => {
      if (!isRecord(entry)) {
        return;
      }
      const vurlId = mapString(entry, "vurl_id");
      if (!numericIdPattern.test(vurlId) || seen.has(vurlId)) {
        return;
      }
      seen.add(vurlId);
      chapters.push({
        id: host.chapterId(sourceId, vurlId),
        source: host.source,
        title: cleanName(mapString(entry, "name")) || "第" + (index + 1) + "集",
        videoUrl: mediaScheme + vurlId,
        currentEpisode: chapters.length + 1,
      });
    });
  } catch (error) {
    warning = String(error.message || error);
  }
  if (chapters.length > 0) {
    drama.totalEpisode = chapters.length;
    drama.episodeCount = chapters.length;
    if (drama.remark === "" && chapters.length > 1) {
      drama.remark = "共" + chapters.length + "集";
      drama.badge = drama.remark;
    }
  } else if (warning === "") {
    warning = "瓜子影视未返回播放列表";
  }
  const entry = { drama, chapters };
  if (warning !== "") {
    entry.warning = warning;
  }
  if (chapters.length > 0) {
    cacheWrite("detail:" + sourceId, entry, 5 * minuteMs);
  }
  return entry;
}

function vurlIdOf(task) {
  const chapter = isRecord(task) && isRecord(task.chapter) ? task.chapter : {};
  const videoUrl = String(chapter.videoUrl || "");
  if (videoUrl.startsWith(mediaScheme)) {
    const id = videoUrl.slice(mediaScheme.length).trim();
    if (numericIdPattern.test(id)) {
      return id;
    }
  }
  for (const raw of [chapter.id, isRecord(task) ? task.chapterId : ""]) {
    const value = String(raw || "");
    const tail = value.slice(value.lastIndexOf(":") + 1).trim();
    if (numericIdPattern.test(tail) && value.includes(":")) {
      return tail;
    }
  }
  throw new Error("瓜子影视章节无效，请刷新详情后重试");
}

function mediaVariant(url, quality, durationMs) {
  // Mirror the TVBox playerContent shape from the Guazi Python source
  // exactly: {parse:0, url, header:{User-Agent, Accept}, format}. No
  // referer field anywhere — the host loopback proxy appears to fill in
  // a Referer whenever the media object mentions one, and this CDN
  // redirects any request carrying a Referer.
  return {
    url,
    quality: quality || 0,
    durationMs: durationMs || 0,
    parse: 0,
    jx: 0,
    format: "application/vnd.apple.mpegurl",
    header: {
      "User-Agent": playerUserAgent,
      Accept: "*/*",
    },
    // Host source (native/core/module_script.go jsMedia.credentials):
    // credentials.userAgent overrides the host's default iPhone Safari
    // UA in doMediaRequest, and omitFetchMetadata drops the Sec-Fetch
    // headers. The Guazi CDN redirects browser-UA requests; with the
    // App UA and no fetch metadata it serves the playlist directly.
    credentials: {
      userAgent: playerUserAgent,
      omitFetchMetadata: true,
    },
  };
}

function fetchPlaylist(url) {
  // Fetch the playlist the way the player should: App UA, no Referer, and
  // do not follow redirects, so a 302 to the placeholder host is visible
  // instead of turning into a DNS error. Non-fatal: if the host will not
  // let the module fetch the CDN host, the variant is simply unverified.
  try {
    const response = host.fetch({
      method: "GET",
      url,
      headers: { "User-Agent": playerUserAgent, Accept: "*/*" },
      body: "",
      limit: 1024 * 1024,
      timeoutMs: 10000,
      followRedirects: false,
      anyStatus: true,
    });
    const status = isRecord(response) && typeof response.status === "number" ? response.status : 0;
    const body = isRecord(response) ? String(response.body || "") : "";
    return status === 200 && body.includes("#EXTM3U") ? body : null;
  } catch (error) {
    return null;
  }
}

function resolveRelativeUrl(base, uri) {
  const value = String(uri || "").trim();
  if (/^https?:\/\//i.test(value)) {
    return value;
  }
  const origin = /^https?:\/\/[^/]+/i.exec(base);
  if (value.startsWith("//")) {
    return base.split(":")[0] + ":" + value;
  }
  if (value.startsWith("/") && origin) {
    return origin[0] + value;
  }
  return base.slice(0, base.lastIndexOf("/") + 1) + value;
}

function masterRendition(variant, body) {
  // If the entry URL is a master playlist, expand every rendition
  // (including 2160/4K) as a switchable variant so the quality menu
  // offers the real档位 instead of letting the player pick from the
  // master. Within the same height prefer AVC over HEVC (wider decoder
  // support), then the higher BANDWIDTH.
  if (!body.includes("#EXT-X-STREAM-INF")) {
    return null;
  }
  const renditions = [];
  const lines = body.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line.startsWith("#EXT-X-STREAM-INF")) {
      continue;
    }
    const uri = (lines[index + 1] || "").trim();
    if (uri === "" || uri.startsWith("#")) {
      continue;
    }
    const resolution = /RESOLUTION=\d+x(\d+)/i.exec(line);
    const codecs = /CODECS="([^"]+)"/i.exec(line);
    const bandwidth = /(?:^|[:,])BANDWIDTH=(\d+)/i.exec(line);
    renditions.push({
      url: resolveRelativeUrl(variant.url, uri),
      height: resolution ? (parseQuality(resolution[1]) || variant.quality) : variant.quality,
      avc: codecs ? /avc1/i.test(codecs[1]) : false,
      bandwidth: bandwidth ? parseInteger(bandwidth[1]) : 0,
    });
  }
  if (renditions.length === 0) {
    return null;
  }
  renditions.sort((a, b) => {
    if (b.height !== a.height) return b.height - a.height;
    if (a.avc !== b.avc) return a.avc ? -1 : 1;
    return b.bandwidth - a.bandwidth;
  });
  const seen = new Set();
  return renditions
    .filter((item) => {
      const quality = item.height || variant.quality;
      if (seen.has(quality)) return false;
      seen.add(quality);
      return true;
    })
    .map((item) =>
      mediaVariant(item.url, item.height || variant.quality, variant.durationMs),
    );
}

function hostOf(url) {
  const match = /^https?:\/\/([^/]+)/i.exec(String(url || ""));
  return match ? match[1] : "?";
}

function fetchRaw(url, withUa, limit, extraHeaders) {
  try {
    const headers = { Accept: "*/*" };
    if (withUa) {
      headers["User-Agent"] = playerUserAgent;
    }
    Object.assign(headers, extraHeaders || {});
    const response = host.fetch({
      method: "GET",
      url,
      headers,
      body: "",
      limit: limit || 1024 * 1024,
      timeoutMs: 10000,
      followRedirects: false,
      anyStatus: true,
    });
    const responseHeaders = isRecord(response) && isRecord(response.headers) ? response.headers : {};
    return {
      status: isRecord(response) && typeof response.status === "number" ? response.status : 0,
      body: isRecord(response) ? String(response.body || "") : "",
      location: firstNonEmpty(responseHeaders.location, responseHeaders.Location),
    };
  } catch (error) {
    return { status: 0, body: "", location: "", error: String(error.message || error) };
  }
}

function finishMedia(media) {
  // Hongguo's web path hands media to host.finishMedia({url, referer});
  // that is presumably how the host registers the exact referer/headers
  // its fetcher and player should use. Returning raw media (1.0.4-1.0.8)
  // left the host to add its own Referer, which the CDN redirects.
  // 1.0.0 used finishMedia too, but the manifest did not yet declare
  // the media CDN host, so it could not work then.
  if (typeof host.finishMedia === "function") {
    try {
      const finished = host.finishMedia(media);
      if (isRecord(finished) && typeof finished.url === "string" && finished.url !== "") {
        return finished;
      }
    } catch (error) {
      // Fall through to raw media.
    }
  }
  return media;
}

function base64EncodeText(text) {
  if (typeof host.base64Encode === "function" && typeof host.utf8Encode === "function") {
    try {
      return host.base64Encode(host.utf8Encode(text));
    } catch (error) {
      // Fall through to the manual encoder.
    }
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let output = "";
  for (let index = 0; index < text.length; index += 3) {
    const a = text.charCodeAt(index) & 255;
    const b = index + 1 < text.length ? text.charCodeAt(index + 1) & 255 : 0;
    const c = index + 2 < text.length ? text.charCodeAt(index + 2) & 255 : 0;
    output += alphabet[a >> 2];
    output += alphabet[((a & 3) << 4) | (b >> 4)];
    output += index + 1 < text.length ? alphabet[((b & 15) << 2) | (c >> 6)] : "=";
    output += index + 2 < text.length ? alphabet[c & 63] : "=";
  }
  return output;
}

function inlinePlaylistMedia(media) {
  // The host player fetches through a loopback proxy that always adds a
  // Referer, and this CDN redirects any request carrying one. The module
  // itself can fetch the playlist cleanly (App UA, no Referer), so hand
  // the player the playlist inline with absolute segment URLs and let it
  // fetch segments directly. Single variant only, so the host cannot
  // fall back to a direct playlist URL it would proxy with a Referer.
  const body = fetchPlaylist(media.url);
  if (body === null || body.includes("#EXT-X-STREAM-INF")) {
    return media;
  }
  const rewritten = body.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (trimmed === "") {
      return line;
    }
    if (trimmed.startsWith("#")) {
      return line.replace(/URI="([^"]+)"/g, (match, uri) =>
        'URI="' + resolveRelativeUrl(media.url, uri) + '"');
    }
    return resolveRelativeUrl(media.url, trimmed);
  }).join("\n");
  const inline = Object.assign({}, media, {
    url: "data:application/vnd.apple.mpegurl;base64," + base64EncodeText(rewritten),
    playlist: rewritten,
    content: rewritten,
    m3u8: rewritten,
  });
  const variant = Object.assign({}, inline);
  delete variant.variants;
  inline.variants = [variant];
  return inline;
}

function resolveMedia(task) {
  const vurlId = vurlIdOf(task);
  const cached = cacheRead("media13:" + vurlId);
  if (isRecord(cached) && typeof cached.url === "string" && cached.url !== "") {
    return cached;
  }
  const result = call("/Resource/vurlDetail", { vurl_id: parseInteger(vurlId) });
  let entries = [];
  if (Array.isArray(result.data)) {
    entries = result.data;
  } else if (isRecord(result.data)) {
    entries = anyList(result.data.list).concat(anyList(result.data.urls));
    if (entries.length === 0 && mapString(result.data, "url") !== "") {
      entries = [result.data];
    }
  }
  const variants = [];
  const seenUrls = new Set();
  const addVariant = (url, quality, durationMs) => {
    if (!/^https?:\/\//i.test(url) || seenUrls.has(url)) {
      return;
    }
    seenUrls.add(url);
    variants.push(mediaVariant(url, quality, durationMs));
  };
  for (const entry of entries) {
    if (!isRecord(entry)) {
      continue;
    }
    const quality = parseQuality(mapString(entry, "resolution", "quality", "name"));
    const duration = Number(mapString(entry, "duration"));
    const durationMs = Number.isFinite(duration) && duration > 0 ? Math.trunc(duration * 1000) : 0;
    const entryUrl = mapString(entry, "url", "m3u8", "play_url");
    addVariant(entryUrl, quality, durationMs);
    // Deliberately not segment_index_url: v1.0.1 kept it as a fallback and
    // the verification step could promote it over the real entry URL, but
    // its segments appear to need the entry's resource_key handling, which
    // surfaced as a generic player error after the playlist loaded.
  }
  if (variants.length === 0) {
    throw new Error("瓜子影视未返回可播放地址，可能是该集已下架或接口变化");
  }
  // Compatibility first: default to the best quality at or below 720p,
  // keep higher qualities as switchable variants. A generic player error
  // after the playlist loads is often the top rendition's codec/bitrate.
  variants.sort((a, b) => {
    const rankA = a.quality > 0 && a.quality <= 720 ? 0 : 1;
    const rankB = b.quality > 0 && b.quality <= 720 ? 0 : 1;
    if (rankA !== rankB) {
      return rankA - rankB;
    }
    return rankA === 0 ? b.quality - a.quality : a.quality - b.quality;
  });
  // Prefer a variant whose playlist actually loads with the App UA, and
  // expand master playlists into concrete per-quality renditions.
  for (let index = 0; index < Math.min(variants.length, 4); index++) {
    const body = fetchPlaylist(variants[index].url);
    if (body === null) {
      continue;
    }
    const renditions = masterRendition(variants[index], body);
    if (renditions !== null && renditions.length > 0) {
      // A concrete rendition replaces the same-quality entry (whose URL
      // is a master playlist the player would re-pick from, so e.g. the
      // 2160 menu item might not actually play 2160); renditions with no
      // same-quality entry are inserted after the verified variant.
      const extra = [];
      for (const rendition of renditions) {
        const pos = variants.findIndex((item) => item.quality === rendition.quality);
        if (pos >= 0) {
          variants[pos] = rendition;
        } else {
          extra.push(rendition);
        }
      }
      variants.splice(index + 1, 0, ...extra);
    }
    if (index > 0) {
      const [verified] = variants.splice(index, 1);
      variants.unshift(verified);
    }
    break;
  }
  const media = Object.assign({}, variants[0], { variants });




  cacheWrite("media13:" + vurlId, media, 5 * minuteMs);
  return media;
}

// ---------- recommendations / rankings ----------

function recommendationCategory(genre) {
  if (genre === "home_feed" || genre === "" || genre === undefined || genre === null) {
    return "home";
  }
  if (genre === "find_drama") {
    try {
      const found = categories().find((item) => item.id.startsWith("pid:"));
      if (found) {
        return found.id;
      }
    } catch (error) {}
    return "home";
  }
  return genre;
}

function validRecommendation(genre, cursor) {
  if (genre !== "home_feed" && genre !== "find_drama" && !validCategory(genre)) {
    throw new Error("未知的瓜子影视推荐频道");
  }
  if (cursor !== null && cursor !== undefined) {
    if (!isRecord(cursor)) {
      throw new Error("瓜子影视推荐分页无效");
    }
    if (cursor.genre !== undefined && cursor.genre !== null && cursor.genre !== genre) {
      throw new Error("瓜子影视推荐分页与频道不符");
    }
    if (cursor.offset !== undefined && cursor.offset !== null &&
        (!Number.isInteger(cursor.offset) || cursor.offset < 0 || cursor.offset > 9999)) {
      throw new Error("瓜子影视推荐分页无效");
    }
    if (cursor.seen !== undefined && cursor.seen !== null &&
        (!Array.isArray(cursor.seen) || cursor.seen.some((id) => typeof id !== "string"))) {
      throw new Error("瓜子影视推荐分页无效");
    }
  }
  return null;
}

function recommendations(genre, cursor, seen) {
  validRecommendation(genre, cursor);
  const category = recommendationCategory(genre);
  let offset = isRecord(cursor) && Number.isInteger(cursor.offset) ? cursor.offset : 0;
  const seenIds = new Set();
  const rawSeen = Array.isArray(seen)
    ? seen
    : (isRecord(cursor) && Array.isArray(cursor.seen) ? cursor.seen : []);
  for (const raw of rawSeen) {
    const value = String(raw);
    seenIds.add(value);
    const separator = value.lastIndexOf(":");
    if (separator >= 0) {
      seenIds.add(value.slice(separator + 1));
    }
  }
  let items = [];
  let hasMore = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const page = catalogPage(offset + 1, category);
    hasMore = page.hasMore;
    items = page.items.filter((item) => !seenIds.has(item.id) && !seenIds.has(item.sourceId));
    offset += 1;
    if (items.length > 0 || !hasMore) {
      break;
    }
  }
  return {
    items,
    cursor: { genre, offset, sessionId: "", cellId: "", showType: "", seen: null },
    hasMore,
  };
}

function rankingPage(boardId, page) {
  if (!rankingBoards[boardId]) {
    throw new Error("未知的瓜子影视榜单");
  }
  page = Math.min(Math.max(parseInt(page, 10) || 1, 1), 10000);
  const all = homeItems();
  const totalPages = Math.max(1, Math.ceil(all.length / pageSize));
  const items = all.slice((page - 1) * pageSize, page * pageSize).map((drama, index) => ({
    rank: (page - 1) * pageSize + index + 1,
    drama,
    metric: drama.remark || drama.score || "",
  }));
  return { items, hasMore: page < totalPages, totalPages, updatedText: "" };
}

// ---------- cover / metadata / stubs for the rest of the interface ----------

function coverAddress(drama, id) {
  // Every exit goes through fixPic: covers handed in by the host or
  // read from an older cache may still carry a dead image host or a
  // plaintext http:// URL that dramaFromItem would have repaired.
  if (isRecord(drama) && firstNonEmpty(drama.cover, drama.coverUrl) !== "") {
    return fixPic(firstNonEmpty(drama.cover, drama.coverUrl));
  }
  const sourceId = sourceIdOf(firstNonEmpty(id, isRecord(drama) ? drama.sourceId : ""));
  const cached = cacheRead("drama:" + sourceId);
  if (isRecord(cached) && firstNonEmpty(cached.cover, cached.coverUrl) !== "") {
    return fixPic(firstNonEmpty(cached.cover, cached.coverUrl));
  }
  return fixPic(fetchVodInfo(sourceId).cover || "");
}

function needsExtraMetadata(drama) {
  return !isRecord(drama) ||
    firstNonEmpty(drama.cover, drama.coverUrl) === "" ||
    firstNonEmpty(drama.desc, drama.intro) === "";
}

function extraMetadata(drama, id) {
  const sourceId = sourceIdOf(firstNonEmpty(id, isRecord(drama) ? drama.sourceId : ""));
  const fresh = fetchVodInfo(sourceId);
  return {
    id: isRecord(drama) && drama.id ? drama.id : fresh.id,
    cover: fresh.cover,
    coverUrl: fresh.coverUrl,
    desc: fresh.desc,
    intro: fresh.intro,
    tags: fresh.tags,
    score: fresh.score,
    views: fresh.views,
    heat: fresh.heat,
    onlineDate: fresh.onlineDate,
    year: fresh.year,
    area: fresh.area,
    actor: fresh.actor,
    director: fresh.director,
  };
}

function seasons() {
  return [];
}

function danmakuIds() {
  return null;
}

function danmaku() {
  throw new Error("瓜子影视不支持弹幕");
}

function devices() {
  return true;
}

function catalogState() {
  const auth = readAuth();
  const state = { version: 1 };
  if (deviceUidPattern.test(String(auth.uid || ""))) {
    state.uid = String(auth.uid).toLowerCase();
  }
  return state;
}

function restoreCatalogState(raw) {
  if (isRecord(raw) && deviceUidPattern.test(String(raw.uid || ""))) {
    const auth = readAuth();
    if (!auth.uid) {
      cacheWrite(authCacheKey, { uid: String(raw.uid).toLowerCase(), token: "", app_user_id: "" }, 0);
    }
  }
  return null;
}

module.exports = {
  categories,
  validCategory,
  catalogPage,
  search,
  detail,
  resolveMedia,
  suggestions,
  validRecommendation,
  recommendations,
  danmakuIds,
  danmaku,
  devices,
  rankingPage,
  seasons,
  coverAddress,
  needsExtraMetadata,
  extraMetadata,
  catalogState,
  restoreCatalogState,
};
