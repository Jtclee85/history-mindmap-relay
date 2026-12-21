import { rpc, loadUnits, TEAM, h, rankTeams, poller, mapFor } from '/common.js';

const app = document.getElementById('app');
const toastEl = document.getElementById('toast');
const SKEY = 'mm-relay-student';

let session = readSession();
let data = null;          // last studentState
let unit = null;          // unit structure for this room
let view = 'map';         // 'map' or a branch index
let built = '';           // key of the screen currently in the DOM
let focusedQ = null;      // blank the student last touched
let pending = new Set();  // qids being submitted
let loop = null;

function readSession() {
  try { return JSON.parse(localStorage.getItem(SKEY)) || null; } catch { return null; }
}
function saveSession(s) {
  session = s;
  try { s ? localStorage.setItem(SKEY, JSON.stringify(s)) : localStorage.removeItem(SKEY); } catch {}
}

let toastTimer;
function toast(msg, kind = 'info') {
  clearTimeout(toastTimer);
  toastEl.textContent = msg;
  toastEl.dataset.kind = kind;
  toastEl.classList.add('show');
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3200);
}

// ---------------------------------------------------------------- join
function joinView(prefill = {}) {
  built = 'join';
  const invited = /^\d{4}$/.test(prefill.code || '') && prefill.invited;
  const code = h('input', {
    id: 'code', class: 'code-input', inputmode: 'numeric', autocomplete: 'off', maxlength: '4',
    pattern: '[0-9]{4}', required: true, value: prefill.code || '', 'aria-describedby': 'join-err',
  });
  const name = h('input', { id: 'name', class: 'name-input', maxlength: '12', autocomplete: 'off', required: true, value: prefill.name || '' });
  const err = h('p', { id: 'join-err', class: 'err', role: 'alert' });
  const btn = h('button', { type: 'submit', class: 'btn-ink' }, '들어가기');
  code.addEventListener('input', () => { code.value = code.value.replace(/\D/g, '').slice(0, 4); });
  const codeRow = invited
    ? h('p', { class: 'invite-room' }, h('span', { class: 'invite-code' }, `방 ${prefill.code}`), ' ',
        h('button', { type: 'button', class: 'link', onclick: () => joinView({ name: name.value }) }, '다른 방 번호 쓰기'))
    : [h('label', { for: 'code' }, '방 번호'), code];
  const form = h('form', {
    class: 'join-form', novalidate: true,
    async onsubmit(e) {
      e.preventDefault();
      err.textContent = '';
      const roomCode = invited ? prefill.code : code.value;
      if (!/^\d{4}$/.test(roomCode)) { err.textContent = '방 번호 네 자리를 써 주세요.'; code.focus(); return; }
      if (!name.value.trim()) { err.textContent = '이름을 써 주세요.'; name.focus(); return; }
      btn.disabled = true; btn.textContent = '들어가는 중';
      try {
        const prev = readSession();
        const res = await rpc('join', {
          code: roomCode, name: name.value,
          studentId: prev && prev.code === roomCode ? prev.studentId : undefined,
        });
        saveSession({ code: res.code, studentId: res.studentId, name: name.value.trim() });
        if (location.pathname !== '/') history.replaceState(null, '', '/');
        startLoop();
      } catch (e2) {
        err.textContent = e2.message;
        btn.disabled = false; btn.textContent = '들어가기';
      }
    },
  },
    codeRow,
    h('label', { for: 'name' }, '내 이름'), name,
    err, btn,
  );
  app.replaceChildren(h('section', { class: 'page join' },
    h('h1', { class: 'title' }, '역사 마인드맵 달리기'),
    h('p', { class: 'lead' }, invited
      ? '선생님이 보낸 초대 링크로 들어왔어요. 내 이름만 쓰면 바로 입장해요.'
      : '선생님이 칠판에 띄운 방 번호와 내 이름을 쓰면, 모둠 친구들과 같은 마인드맵을 함께 채워요.'),
    form,
  ));
  (invited || prefill.code ? name : code).focus();
}

// ---------------------------------------------------------------- waiting
function waitView() {
  const { room, me, mates } = data;
  const key = `wait:${me.team}:${room.status}:${(mates || []).map((m) => m.name).join(',')}`;
  if (built === key) return;
  built = key;
  const t = me.team ? TEAM[me.team] : null;
  const headline = me.team
    ? h('h2', { class: 'wait-head' }, h('mark', { style: { '--hl': t.chalk } }, `${me.team}모둠`), '이 됐어요')
    : h('h2', { class: 'wait-head' }, '선생님이 모둠을 짜고 있어요');
  const sub = me.team
    ? (room.status === 'lobby' ? '선생님이 시작하면 지도가 바로 열려요.' : '곧 지도가 열려요.')
    : '이름이 선생님 화면에 올라갔어요. 모둠이 정해질 때까지 기다려 주세요.';
  app.replaceChildren(h('section', { class: 'page wait' },
    h('p', { class: 'me-name' }, me.name),
    headline,
    h('p', { class: 'lead' }, sub),
    me.team && mates?.length ? h('div', { class: 'mates' },
      h('p', { class: 'mates-label' }, '같은 모둠 친구'),
      h('ul', {}, mates.map((m) => h('li', { class: m.online ? 'on' : '' }, m.name, m.id === me.id ? ' (나)' : ''))),
    ) : null,
    h('p', { class: 'room-foot' }, `방 ${room.code}`, ' ', h('button', { class: 'link', onclick: leave }, '다른 이름으로 들어가기')),
  ));
}

function leave() {
  loop?.stop();
  const code = session?.code;
  saveSession(null);
  data = null; built = '';
  joinView({ code, invited: true });
}

// ---------------------------------------------------------------- play
function solvedMap() {
  const m = new Map();
  for (const a of data.answers || []) m.set(a.qid, a);
  return m;
}

function playView() {
  const { room, me } = data;
  const key = `play:${room.unit}:${me.team}:${view}`;
  if (built !== key) {
    built = key;
    buildPlay();
  }
  patchPlay();
}

let refs = {};
function buildPlay() {
  const { room, me } = data;
  const t = TEAM[me.team];
  document.documentElement.style.setProperty('--hl', t.chalk);
  document.documentElement.style.setProperty('--team-ink', t.ink);
  refs = { blanks: new Map(), nodes: [], cells: new Map() };

  refs.count = h('span', { class: 'stat-num' });
  refs.hintLeft = h('span', { class: 'stat-num' });
  refs.status = h('p', { class: 'status-line', role: 'status' });
  const bar = h('header', { class: 'playbar' },
    h('div', { class: 'playbar-title' },
      h('span', { class: 'unit-name' }, unit.title),
      h('span', { class: 'team-tag' }, h('mark', {}, `${me.team}모둠`), ` ${me.name}`),
    ),
    h('div', { class: 'playbar-stats' },
      h('span', { class: 'stat' }, '우리 모둠 ', refs.count, ` / ${unit.total}칸`),
      h('span', { class: 'stat' }, '힌트 ', refs.hintLeft, '개 남음'),
    ),
  );
  refs.race = h('div', { class: 'race', 'aria-label': '모둠별 진행' });

  let body;
  if (view === 'map') body = buildMap();
  else body = buildBranch(view);

  refs.hintBtn = h('button', {
    class: 'btn-ink hint-btn', type: 'button',
    onmousedown: (e) => e.preventDefault(),
    onclick: askHint,
  }, '힌트 보기');
  refs.hintText = h('span', { class: 'hint-text' });
  const foot = view === 'map' ? null : h('div', { class: 'hintbar' }, refs.hintText, refs.hintBtn);

  app.replaceChildren(h('div', { class: 'play' }, bar, refs.status, refs.race, body, foot));
  window.scrollTo({ top: 0 });
}

function buildMap() {
  const eraCounts = [];
  const hub = h('div', { class: 'hub' },
    h('p', { class: 'hub-title' }, unit.title),
    h('p', { class: 'hub-sub' }, `가지 ${unit.branches.length}개, 빈칸 ${unit.total}개. 가지를 눌러 들어가서 채워요. 모둠 친구가 맞힌 칸은 내 화면에도 바로 칠해져요.`),
  );
  let n = 0;
  const eras = unit.eras.map((era, ei) => {
    const count = h('span', { class: 'era-count' });
    eraCounts.push({ count, era });
    const nodes = era.branches.map((b) => {
      const i = n++;
      const cells = h('span', { class: 'cells', 'aria-hidden': 'true' }, b.qs.map((qid) => {
        const c = h('i', {}); refs.cells.set(qid, c); return c;
      }));
      const cnt = h('span', { class: 'node-count' });
      const here = h('span', { class: 'node-here' });
      const node = h('button', { class: 'node', type: 'button', onclick: () => go(i) },
        h('span', { class: 'node-head' }, h('span', { class: 'node-num' }, i + 1), h('span', { class: 'node-title' }, b.title)),
        cells,
        h('span', { class: 'node-foot' }, cnt, here),
      );
      refs.nodes.push({ node, count: cnt, here, b });
      return node;
    });
    return h('section', { class: 'era' },
      h('h2', { class: 'era-head' },
        h('span', { class: 'era-dot', 'aria-hidden': 'true' }),
        h('span', { class: 'era-title' }, era.title),
        h('span', { class: 'era-sub' }, era.sub),
        count,
      ),
      h('div', { class: 'era-nodes' }, nodes),
    );
  });
  refs.eraCounts = eraCounts;
  return h('div', { class: 'mindmap' }, hub, h('div', { class: 'eras' }, eras));
}

function buildBranch(i) {
  const b = unit.branches[i];
  refs.here = h('span', { class: 'branch-here' });
  const nav = h('div', { class: 'branch-nav' },
    h('button', { class: 'link back', type: 'button', onclick: () => go('map') }, '전체 지도로'),
    h('p', { class: 'branch-era' }, b.era.title),
    h('h2', { class: 'branch-title' }, h('span', { class: 'node-num' }, i + 1), b.title),
    h('span', { class: 'branch-pages' }, b.pages),
    refs.here,
  );
  const sheet = h('div', { class: 'sheet' }, b.sections.map((s) => h('section', { class: 'sec' },
    h('h3', {}, s.title),
    s.lines.map((line) => h('p', { class: 'line' }, line.map((part) => part.q ? buildBlank(part) : part.t))),
  )));
  const prev = i > 0 ? h('button', { class: 'pager-btn', type: 'button', onclick: () => go(i - 1) }, `이전 가지: ${i}. ${unit.branches[i - 1].title}`) : h('span');
  const next = i < unit.branches.length - 1 ? h('button', { class: 'pager-btn', type: 'button', onclick: () => go(i + 1) }, `다음 가지: ${i + 2}. ${unit.branches[i + 1].title}`) : h('span');
  return h('div', { class: 'branch' }, nav, sheet, h('div', { class: 'pager' }, prev, next));
}

function buildBlank(part) {
  const qid = part.q;
  const width = Math.max(4.2, part.len * 1.12 + 1.4);
  const input = h('input', {
    'aria-label': `${qid}번 빈칸`, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    enterkeyhint: 'done', style: { width: width + 'em' },
  });
  const done = h('span', { class: 'answer' });
  const wrap = h('span', { class: 'blank' }, h('sup', {}, qid), input, done);
  input.addEventListener('focus', () => { focusedQ = qid; markFocus(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(qid); }
  });
  input.addEventListener('change', () => submit(qid));
  refs.blanks.set(qid, { wrap, input, done });
  return wrap;
}

function markFocus() {
  for (const [q, r] of refs.blanks) r.wrap.classList.toggle('focus', q === focusedQ);
  patchHintBar();
}

async function submit(qid) {
  const r = refs.blanks.get(qid);
  if (!r || pending.has(qid)) return;
  const value = r.input.value.trim();
  if (!value) return;
  if (data.room.status !== 'playing') { toast(data.room.status === 'ended' ? '활동이 끝나서 더 입력할 수 없어요.' : '아직 시작 전이에요.', 'bad'); return; }
  pending.add(qid);
  r.wrap.classList.add('checking');
  try {
    const res = await rpc('submit', { code: session.code, studentId: session.studentId, qid, value });
    if (res.correct) {
      if (!res.already) {
        data.answers = [...(data.answers || []), { qid, value, by_name: data.me.name }];
        toast(res.finished ? '마지막 칸까지 채웠어요. 우리 모둠 완주!' : `${qid}번 정답`, 'good');
      } else {
        toast(`${qid}번은 ${res.by || '친구'}가 먼저 맞혔어요.`, 'info');
      }
      patchPlay();
      loop?.now();
    } else {
      r.input.value = '';
      r.wrap.classList.remove('shake'); void r.wrap.offsetWidth; r.wrap.classList.add('shake');
      toast(`${qid}번은 다시 생각해 봐요. 교과서 쪽수를 확인해 보세요.`, 'bad');
    }
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    pending.delete(qid);
    r.wrap.classList.remove('checking');
  }
}

async function askHint() {
  const qid = focusedQ;
  if (!qid || !refs.blanks.has(qid)) { toast('힌트를 볼 빈칸을 먼저 누르세요.', 'info'); return; }
  if (solvedMap().has(qid)) { toast(`${qid}번은 이미 맞혔어요.`, 'info'); return; }
  refs.hintBtn.disabled = true;
  try {
    const res = await rpc('hint', { code: session.code, studentId: session.studentId, qid });
    data.hints = { ...(data.hints || {}), [qid]: res.hint };
    if (res.charged) data.hintsUsed = (data.hintsUsed || 0) + 1;
    toast(`${qid}번 힌트: ${res.hint}`, 'info');
    patchPlay();
    refs.blanks.get(qid)?.input.focus();
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    refs.hintBtn.disabled = false;
    patchHintBar();
  }
}

function patchHintBar() {
  if (!refs.hintText || !data) return;
  const left = data.room.hintLimit - (data.hintsUsed || 0);
  const solved = solvedMap();
  if (data.room.status !== 'playing') {
    refs.hintText.textContent = data.room.status === 'ended' ? '활동이 끝났어요.' : '시작 전이에요.';
    refs.hintBtn.disabled = true; return;
  }
  if (!focusedQ || !refs.blanks.has(focusedQ)) {
    refs.hintText.textContent = `빈칸을 누른 뒤 힌트를 보면 초성이 나와요. 모둠 전체가 ${data.room.hintLimit}개를 함께 써요.`;
    refs.hintBtn.textContent = '힌트 보기';
    refs.hintBtn.disabled = left <= 0;
    return;
  }
  const had = data.hints?.[focusedQ];
  refs.hintText.textContent = solved.has(focusedQ) ? `${focusedQ}번은 맞혔어요.`
    : had ? `${focusedQ}번 힌트는 이미 열렸어요: ${had}`
    : `${focusedQ}번 빈칸 힌트를 열면 모둠 힌트가 하나 줄어요.`;
  refs.hintBtn.textContent = `${focusedQ}번 힌트 보기`;
  refs.hintBtn.disabled = solved.has(focusedQ) || !!had || left <= 0;
}

function patchPlay() {
  const { room, me } = data;
  const solved = solvedMap();
  const hints = data.hints || {};
  refs.count.textContent = solved.size;
  refs.hintLeft.textContent = Math.max(0, room.hintLimit - (data.hintsUsed || 0));

  const st = room.status === 'ended'
    ? '활동이 끝났어요. 채운 칸은 그대로 남아 있어요.'
    : solved.size >= unit.total ? '우리 모둠이 모든 빈칸을 채웠어요.' : '';
  refs.status.textContent = st;
  refs.status.hidden = !st;

  // blanks in branch view
  for (const [qid, r] of refs.blanks) {
    const a = solved.get(qid);
    r.wrap.classList.toggle('solved', !!a);
    if (a) {
      if (r.done.textContent !== a.value) r.done.textContent = a.value;
      r.done.title = `${a.by_name}가 맞혔어요`;
      if (document.activeElement === r.input) r.input.blur();
    }
    r.input.disabled = room.status !== 'playing';
    const hint = hints[qid];
    r.input.placeholder = hint || '';
    r.wrap.classList.toggle('hinted', !!hint && !a);
  }
  // cells on map
  for (const [qid, c] of refs.cells) {
    c.className = solved.has(qid) ? 'on' : hints[qid] ? 'hint' : '';
  }
  const mates = data.mates || [];
  for (const [i, n] of refs.nodes.entries()) {
    const got = n.b.qs.filter((q) => solved.has(q)).length;
    n.count.textContent = `${got} / ${n.b.qs.length}`;
    n.node.classList.toggle('complete', got === n.b.qs.length);
    const here = mates.filter((m) => m.online && m.branch === i && m.id !== me.id).map((m) => m.name);
    n.here.textContent = here.length ? here.join(', ') : '';
    n.node.setAttribute('aria-label', `${i + 1}번 가지 ${n.b.title}, ${got}칸 채움, 전체 ${n.b.qs.length}칸${here.length ? ', 지금 ' + here.join(', ') + ' 있음' : ''}`);
  }
  for (const { count, era } of refs.eraCounts || []) {
    count.textContent = `${era.branches.reduce((s, b) => s + b.qs.filter((q) => solved.has(q)).length, 0)} / ${era.total}`;
  }
  if (refs.here) {
    const here = mates.filter((m) => m.online && m.branch === view && m.id !== me.id).map((m) => m.name);
    refs.here.textContent = here.length ? `같이 보는 친구: ${here.join(', ')}` : '';
  }
  patchRace();
  patchHintBar();
}

function patchRace() {
  const race = data.race;
  refs.race.hidden = !race || view !== 'map';
  if (!race || view !== 'map') return;
  const rank = rankTeams(race);
  refs.race.replaceChildren(
    h('p', { class: 'race-label' }, '모둠 경주'),
    ...race.map((t) => {
      const pct = Math.round((t.solved / data.room.total) * 100);
      return h('div', { class: 'lane' + (t.team === data.me.team ? ' mine' : '') },
        h('span', { class: 'lane-name' }, `${t.team}모둠`),
        h('span', { class: 'lane-track' }, h('span', { class: 'lane-fill', style: { width: pct + '%', '--c': TEAM[t.team].chalk } })),
        h('span', { class: 'lane-num' }, t.finishedAt ? `완주 ${rank[t.team]}등` : `${t.solved}칸`),
      );
    }),
  );
}

function go(v) {
  view = v;
  focusedQ = null;
  built = '';
  playView();
  loop?.now();
}

// ---------------------------------------------------------------- loop
async function tick() {
  if (!session) return;
  try {
    data = await rpc('studentState', {
      code: session.code, studentId: session.studentId,
      branch: typeof view === 'number' ? view : null,
    });
  } catch (e) {
    if (e.code === 'gone' || e.code === 'no_room') {
      const code = session.code, name = session.name;
      saveSession(null); data = null;
      joinView({ code: e.code === 'gone' ? code : '', name, invited: e.code === 'gone' });
      toast(e.message, 'bad');
      throw Object.assign(new Error('stop'), { fatal: true });
    }
    if (built === 'loading') app.replaceChildren(h('p', { class: 'page lead' }, e.message));
    else toast(e.message, 'bad');
    throw e;
  }
  const units = await loadUnits();
  if (!unit || unit.key !== data.room.unit) unit = { ...mapFor(units, data.room.eras), key: data.room.unit };
  if (data.room.status === 'lobby' || !data.me.team) {
    view = 'map';
    waitView();
  } else {
    playView();
  }
}

function startLoop() {
  loop?.stop();
  built = 'loading';
  app.replaceChildren(h('p', { class: 'page lead' }, '방에 들어가는 중이에요.'));
  loop = poller(tick, 2000);
}

// Invite links: /r/1234 (also accepts the older /?room=1234)
const pathRoom = location.pathname.match(/^\/r\/(\d{4})\/?$/)?.[1];
const urlRoom = pathRoom || new URLSearchParams(location.search).get('room');
if (session && (!urlRoom || urlRoom === session.code)) {
  if (urlRoom) history.replaceState(null, '', '/');
  startLoop();
} else joinView({ code: urlRoom || '', invited: !!urlRoom });
