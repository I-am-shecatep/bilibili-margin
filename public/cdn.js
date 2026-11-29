// 映间 MARGIN · 视频 CDN 节点（v0.47.2，评论区：想像 bilisail 那样手动选节点）
// 运行在页面主环境（MAIN world），document_start。设置里选好的节点由内容脚本写进 localStorage['margin:cdn']；
// 为空就什么都不做。只改 playurl 返回里视频 / 音频流的主机名，路径和签名参数原样保留。
(() => {
  let host = '';
  try { host = localStorage.getItem('margin:cdn') || ''; } catch (e) { /* 读不到就不改 */ }
  // Keep destinations in sync with the node picker. Other akamaized.net tenants are unrelated.
  if (!/^upos-sz-mirror(?:ali|alib|cos|cosb|hw|hwb|08c|bd|aliov|cosov)\.bilivideo\.com$/.test(host) && host !== 'upos-hz-mirrorakam.akamaized.net') return;
  if (sessionStorage.getItem('margin:off')) return;

  const mediaUrl = (u) => {
    if (typeof u !== 'string') return;
    try {
      const x = new URL(u);
      if (x.protocol !== 'https:' || x.username || x.password || x.port || !x.pathname.includes('/upgcxcode/')) return;
      if (/\.(?:bilivideo\.com|bilivideo\.cn|szbdyd\.com)$/.test(x.hostname) || x.hostname === 'upos-hz-mirrorakam.akamaized.net') return x;
    } catch (e) { /* Not a media URL. */ }
  };
  // 一条流：取第一个 upos 地址（主地址是 PCDN 时就用备用里的）改成选中的主机
  const fixStream = (s) => {
    if (!s || typeof s !== 'object') return false;
    let changed = false;
    for (const [main, back] of [['baseUrl', 'backupUrl'], ['base_url', 'backup_url'], ['url', 'backup_url']]) {
      if (typeof s[main] !== 'string') continue;
      const all = [s[main], ...(Array.isArray(s[back]) ? s[back] : [])].map(mediaUrl).filter(Boolean);
      const ok = all.find(x => !/(?:^|\.)mcdn\.bilivideo\.cn$|\.szbdyd\.com$/.test(x.hostname));
      if (!ok || ok.hostname === host && s[main] === ok.href) continue;
      if (Array.isArray(s[back])) s[back] = all.map(x => x.href);
      ok.hostname = host;
      s[main] = ok.href;
      changed = true;
    }
    return changed;
  };
  const walk = (o, d = 0) => {
    if (!o || typeof o !== 'object' || d > 8) return false;
    let changed = false;
    const fix = stream => { if (fixStream(stream)) changed = true; };
    if (o.dash && typeof o.dash === 'object') {
      for (const k of ['video', 'audio']) (o.dash[k] || []).forEach(fix);
      (o.dash.dolby?.audio || []).forEach(fix);
      if (o.dash.flac?.audio) fix(o.dash.flac.audio);
    }
    if (Array.isArray(o.durl)) o.durl.forEach(fix);
    for (const v of Object.values(o)) if (v && typeof v === 'object' && v !== o.dash && walk(v, d + 1)) changed = true;
    return changed;
  };
  const isPlay = (u) => {
    try {
      const x = new URL(u, location.href);
      return x.protocol === 'https:' && !x.username && !x.password && !x.port && /^(?:[\w-]+\.)*bilibili\.com$/.test(x.hostname)
        && /^\/(?:x\/player\/(?:(?:wbi|online)\/)?playurl|pgc\/player\/web\/(?:v2\/)?playurl|ogv\/player\/playview)\/?$/.test(x.pathname);
    } catch (e) { return false; }
  };
  // walk changes URLs only. Substitute small indexes for *all* numeric tokens while walking,
  // then put each exact original lexeme back. Quoted numbers and escaped strings stay strings.
  const tokens = /"(?:[^"\\]|\\.)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[Ee][+-]?\d+)?/g;
  const rewrite = (text) => {
    try {
      const numbers = [];
      const indexed = text.replace(tokens, t => t[0] === '"' ? t : String(numbers.push(t) - 1));
      const j = JSON.parse(indexed);
      if (!walk(j)) return text;
      return JSON.stringify(j).replace(tokens, t => t[0] === '"' ? t : numbers[t]);
    } catch (e) { return text; }
  };

  // 首屏：页面内联的 window.__playinfo__
  let pi;
  try {
    Object.defineProperty(window, '__playinfo__', { configurable: true, get: () => pi, set: (v) => { try { walk(v); } catch (e) { /* 保持原样 */ } pi = v; } });
  } catch (e) { /* 已被定义 */ }

  // 切集 / 换清晰度：fetch 与 XHR
  const of = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' || input instanceof URL ? input : input && input.url;
    const p = of.apply(this, arguments);
    if (!isPlay(url)) return p;
    return p.then(async (r) => {
      if (r.url && !isPlay(r.url)) return r;
      try {
        const raw = await r.clone().text(), t = rewrite(raw);
        return t === raw ? r : new Response(t, { status: r.status, statusText: r.statusText, headers: r.headers });
      } catch (e) { return r; }
    });
  };
  const XO = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) {
    this.__mgPlay = isPlay(u); this.__mgOut = undefined; this.__mgObj = false;
    return XO.apply(this, arguments);
  };
  const desc = (k) => Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, k);
  const rt = desc('responseText'), rs = desc('response');
  Object.defineProperty(XMLHttpRequest.prototype, 'responseText', { configurable: true, get() {
    const v = rt.get.call(this);
    if (!this.__mgPlay || this.readyState !== 4 || (this.responseURL && !isPlay(this.responseURL))) return v;
    if (this.__mgOut === undefined) this.__mgOut = rewrite(v);
    return this.__mgOut;
  } });
  Object.defineProperty(XMLHttpRequest.prototype, 'response', { configurable: true, get() {
    const v = rs.get.call(this);
    if (!this.__mgPlay || this.readyState !== 4 || (this.responseURL && !isPlay(this.responseURL))) return v;
    if (typeof v === 'string') return this.responseText;
    if (v && typeof v === 'object' && !(v instanceof ArrayBuffer) && !(v instanceof Blob)) { if (!this.__mgObj) { walk(v); this.__mgObj = true; } return v; }
    return v;
  } });
})();
