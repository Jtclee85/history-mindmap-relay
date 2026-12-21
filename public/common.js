// Shared helpers for student and teacher pages.
export async function rpc(action, payload = {}) {
  let res;
  try {
    res = await fetch('/api/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...payload }),
    });
  } catch {
    throw Object.assign(new Error('인터넷 연결이 끊겼어요. 연결되면 자동으로 다시 이어져요.'), { code: 'offline' });
  }
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) throw Object.assign(new Error(data.message || '요청을 처리하지 못했어요.'), { code: data.error || 'http' });
  return data;
}

let unitsPromise;
export function loadUnits() {
  unitsPromise ||= fetch('/units.json').then((r) => r.json());
  return unitsPromise;
}

// Chalk colours for the board, and a darker ink twin for text on paper.
export const TEAM = [
  null,
  { chalk: '#F1D36B', ink: '#8A6A00', name: '노랑' },
  { chalk: '#F4A6A6', ink: '#B0414F', name: '분홍' },
  { chalk: '#9FD0F0', ink: '#2669A3', name: '하늘' },
  { chalk: '#A8E0B8', ink: '#2B7F4D', name: '연두' },
  { chalk: '#F6B87A', ink: '#A8581A', name: '주황' },
  { chalk: '#C9B3F0', ink: '#6449AE', name: '보라' },
  { chalk: '#E9E7DC', ink: '#55555A', name: '하양' },
  { chalk: '#D4E681', ink: '#5E7113', name: '라임' },
];

export function h(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [sk, sv] of Object.entries(v)) {
        if (sk.startsWith('--')) node.style.setProperty(sk, sv); else node.style[sk] = sv;
      }
    }
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'html') node.innerHTML = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

// Rank teams: finished first by time, then by solved count.
export function rankTeams(teams, solvedOf = (t) => t.solved) {
  const sorted = [...teams].sort((a, b) => {
    const fa = a.finishedAt ? Date.parse(a.finishedAt) : Infinity;
    const fb = b.finishedAt ? Date.parse(b.finishedAt) : Infinity;
    if (fa !== fb) return fa - fb;
    return solvedOf(b) - solvedOf(a);
  });
  const rank = {};
  let prev = null, prevRank = 0;
  sorted.forEach((t, i) => {
    const key = t.finishedAt ? 'f' + t.finishedAt : 's' + solvedOf(t);
    const r = key === prev ? prevRank : i + 1;
    rank[t.team] = r; prev = key; prevRank = r;
  });
  return rank;
}

// Poll loop that slows down when the tab is hidden and backs off on errors.
export function poller(fn, every) {
  let timer = null, stopped = false, fails = 0;
  async function tick() {
    if (stopped) return;
    try { await fn(); fails = 0; } catch (e) { fails++; if (e && e.fatal) { stopped = true; return; } }
    const base = document.hidden ? every * 4 : every;
    timer = setTimeout(tick, Math.min(base * (1 + fails), 10000));
  }
  tick();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !stopped) { clearTimeout(timer); tick(); } });
  return { now() { clearTimeout(timer); tick(); }, stop() { stopped = true; clearTimeout(timer); } };
}

export function fmtElapsed(ms) {
  if (!(ms >= 0)) return '0:00';
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

// One semester map, optionally narrowed to some eras. Branch numbers run 1..N across eras.
export function mapFor(units, eraIds) {
  const eras = units.eras.filter((e) => !eraIds || eraIds.includes(e.id));
  const all = eras.length === units.eras.length;
  const branches = [];
  eras.forEach((e, ei) => e.branches.forEach((b) => branches.push({ ...b, era: e, eraIdx: ei })));
  return {
    title: all ? '5학년 2학기 사회 전체' : eras.map((e) => e.title).join(', '),
    all, eras, branches,
    total: eras.reduce((s, e) => s + e.total, 0),
  };
}
