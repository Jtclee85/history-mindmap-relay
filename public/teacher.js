import { rpc, loadUnits, TEAM, h, rankTeams, poller, fmtElapsed, mapFor } from '/common.js';
import { createBgm } from '/bgm.js';

const app = document.getElementById('app');
const dlg = document.getElementById('dlg');
const toastEl = document.getElementById('toast');
const RKEY = 'mm-relay-teacher-rooms';

let auth = null;        // { code, key }
let data = null;        // last teacherState
let units = null;
let unit = null;
let built = '';
let loop = null;
let clockOffset = 0;    // server now - client now
let dragging = false;
let menuOpen = false;
let lastSolved = {};    // team -> solved count, for the score pulse
let showRoster = false; // roster drawer during play
const bgm = createBgm();
const MKEY = 'mm-relay-music';
let musicOn = (() => { try { return localStorage.getItem(MKEY) !== 'off'; } catch { return true; } })();
let finishedSeen = null;  // teams already across the line, for the finish jingle
function setMusic(on) {
  musicOn = on;
  try { localStorage.setItem(MKEY, on ? 'on' : 'off'); } catch {}
  if (on && data?.room.status === 'playing') bgm.start(); else bgm.stop();
  patchMusicBtn();
}
function patchMusicBtn() {
  const b = raceRefs?.musicBtn;
  if (!b) return;
  b.textContent = bgm.playing ? '배경 음악 끄기' : '배경 음악 켜기';
  b.setAttribute('aria-pressed', String(bgm.playing));
}
// Browsers only allow sound after a click: the first click anywhere starts the music.
document.addEventListener('pointerdown', (e) => {
  if (e.target.closest?.('.music-btn')) return;
  if (musicOn && data?.room.status === 'playing' && !bgm.playing) bgm.start().then(patchMusicBtn);
});

let toastTimer;
function toast(msg) {
  clearTimeout(toastTimer);
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3000);
}
function rooms() { try { return JSON.parse(localStorage.getItem(RKEY)) || []; } catch { return []; } }
function rememberRoom(r) {
  const list = [r, ...rooms().filter((x) => x.code !== r.code)].slice(0, 6);
  try { localStorage.setItem(RKEY, JSON.stringify(list)); } catch {}
}
const act = async (action, extra = {}) => {
  try {
    const res = await rpc(action, { ...auth, ...extra });
    loop?.now();
    return res;
  } catch (e) { toast(e.message); throw e; }
};
const studentUrl = () => `${location.origin}/r/${auth.code}`;
async function copyInvite() {
  const url = studentUrl();
  try {
    await navigator.clipboard.writeText(url);
    toast('초대 링크를 복사했어요. 학급 메신저나 패들렛에 붙여 넣으세요.');
  } catch {
    window.prompt('아래 초대 링크를 복사하세요.', url);
  }
}
const inviteBtn = (label = '초대 링크 복사') => h('button', { class: 'btn-chalk', type: 'button', onclick: copyInvite }, label);

// ---------------------------------------------------------------- setup
function setupView() {
  built = 'setup';
  const chosen = new Set(units.eras.map((e) => e.id));
  let teams = 4;
  const count = h('output', { class: 'stepper-num', 'aria-live': 'polite' }, teams);
  const step = (d) => { teams = Math.max(2, Math.min(8, teams + d)); count.textContent = teams; };
  const err = h('p', { class: 'err', role: 'alert' });
  const createBtn = h('button', { class: 'btn-chalk primary big', type: 'submit' }, '방 만들기');
  const summary = h('p', { class: 'scope-sum', 'aria-live': 'polite' });
  const sync = () => {
    const m = mapFor(units, [...chosen]);
    summary.textContent = chosen.size ? `${m.all ? '2학기 전체' : '고른 범위'}: 가지 ${m.branches.length}개, 빈칸 ${m.total}개` : '시대를 하나 이상 골라 주세요.';
    createBtn.disabled = chosen.size === 0;
  };
  const eraList = h('div', { class: 'unit-pick' }, units.eras.map((u, i) => {
    const id = 'u-' + u.id;
    return h('label', { class: 'unit-opt', for: id },
      h('input', { type: 'checkbox', id, value: u.id, checked: true, onchange: (ev) => { ev.target.checked ? chosen.add(u.id) : chosen.delete(u.id); sync(); } }),
      h('span', { class: 'unit-opt-num' }, i + 1),
      h('span', { class: 'unit-opt-title' }, u.title),
      h('span', { class: 'unit-opt-meta' }, `가지 ${u.branches.length}개, 빈칸 ${u.total}개`),
    );
  }));
  sync();
  const recent = rooms();
  app.replaceChildren(h('div', { class: 'board setup' },
    h('header', { class: 'setup-head' },
      h('h1', { class: 'chalk-title' }, '역사 마인드맵 달리기'),
      h('p', { class: 'dim' }, '5학년 2학기 사회를 한 장의 마인드맵으로 모았어요. 모둠마다 같은 마인드맵을 함께 채우고, 칠판에서 모둠별 진행을 경주로 봅니다.'),
    ),
    h('form', {
      class: 'setup-form',
      async onsubmit(e) {
        e.preventDefault();
        if (!chosen.size) return;
        createBtn.disabled = true; err.textContent = '';
        try {
          const res = await rpc('createRoom', { eras: [...chosen], teamCount: teams });
          auth = { code: res.code, key: res.key };
          rememberRoom({ ...auth, at: Date.now() });
          location.hash = `${res.code}.${res.key}`;
        } catch (e2) { err.textContent = e2.message; createBtn.disabled = false; }
      },
    },
      h('fieldset', {}, h('legend', {}, '범위'),
        h('p', { class: 'dim small' }, '처음에는 네 시대가 모두 골라져 있어요. 수업 시간이 짧으면 일부만 남기세요.'),
        eraList, summary),
      h('fieldset', { class: 'teams-field' }, h('legend', {}, '모둠 수'),
        h('div', { class: 'stepper' },
          h('button', { type: 'button', class: 'btn-chalk', 'aria-label': '모둠 하나 줄이기', onclick: () => step(-1) }, '−'),
          count,
          h('button', { type: 'button', class: 'btn-chalk', 'aria-label': '모둠 하나 늘리기', onclick: () => step(1) }, '+'),
        ),
        h('p', { class: 'dim small' }, '방을 연 뒤에도 시작 전까지 바꿀 수 있어요.'),
      ),
      err, createBtn,
    ),
    recent.length ? h('section', { class: 'recent' },
      h('h2', {}, '최근에 연 방'),
      h('ul', {}, recent.map((r) => h('li', {},
        h('a', { href: `#${r.code}.${r.key}` }, `방 ${r.code}`),
        ' ', h('span', { class: 'dim' }, `${r.title || ''} ${new Date(r.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`),
      ))),
    ) : null,
  ));
}

// ---------------------------------------------------------------- room
async function tick() {
  let res;
  try {
    res = await rpc('teacherState', auth);
  } catch (e) {
    if (e.code === 'no_room' || e.code === 'forbidden') {
      app.replaceChildren(h('div', { class: 'board setup' },
        h('h1', { class: 'chalk-title' }, '방을 열 수 없어요'),
        h('p', {}, e.message),
        h('p', {}, h('a', { href: '#', class: 'btn-chalk' }, '새 방 만들기')),
      ));
      throw Object.assign(e, { fatal: true });
    }
    toast(e.message);
    throw e;
  }
  data = res;
  clockOffset = Date.parse(res.now) - Date.now();
  if (!unit || unit.key !== data.room.unit) unit = { ...mapFor(units, data.room.eras), key: data.room.unit };
  const saved = rooms().find((r) => r.code === auth.code);
  if (saved && saved.title !== unit.title) rememberRoom({ ...saved, title: unit.title });
  render();
}

function render() {
  if (dragging || menuOpen) return;
  const st = data.room.status;
  const shape = `${st}:${data.room.teamCount}:${showRoster}`;
  if (built !== shape) {
    built = shape;
    if (st === 'lobby') buildLobby(); else buildRace();
  }
  if (st === 'lobby') patchLobby(); else patchRace();
}

// --- shared top line and chalk tray
function topLine(extra) {
  return h('header', { class: 'topline' },
    h('div', { class: 'room-id' },
      h('span', { class: 'dim' }, '방 번호'),
      h('span', { class: 'room-code' }, data.room.code),
    ),
    h('div', { class: 'unit-label' },
      h('span', { class: 'unit-title' }, unit.title),
      h('span', { class: 'dim' }, `모둠 ${data.room.teamCount}개, 가지 ${unit.branches.length}개, 빈칸 ${unit.total}개`),
    ),
    extra,
  );
}
function tray(...buttons) {
  return h('footer', { class: 'tray' }, h('div', { class: 'tray-inner' }, ...buttons));
}
function fullscreenBtn() {
  return h('button', {
    class: 'btn-chalk', type: 'button',
    onclick: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.()),
  }, '전체 화면');
}

// --- lobby
let lobbyRefs = {};
function buildLobby() {
  lobbyRefs = {};
  const qr = h('div', { class: 'qr', 'aria-label': '학생 접속 QR 코드' });
  drawQr(qr);
  lobbyRefs.joined = h('span', {});
  lobbyRefs.pool = h('div', { class: 'pool dropzone', 'data-team': '' });
  lobbyRefs.cols = h('div', { class: 'team-cols' });
  lobbyRefs.startBtn = h('button', { class: 'btn-chalk primary big', type: 'button', onclick: start }, '활동 시작');
  const teamsStep = h('span', { class: 'mini-stepper' },
    h('button', { class: 'btn-chalk small', type: 'button', 'aria-label': '모둠 하나 줄이기', onclick: () => act('setTeamCount', { teamCount: data.room.teamCount - 1 }) }, '−'),
    h('span', {}, `모둠 ${data.room.teamCount}개`),
    h('button', { class: 'btn-chalk small', type: 'button', 'aria-label': '모둠 하나 늘리기', onclick: () => act('setTeamCount', { teamCount: data.room.teamCount + 1 }) }, '+'),
  );
  app.replaceChildren(h('div', { class: 'board lobby' },
    topLine(null),
    h('div', { class: 'lobby-grid' },
      h('section', { class: 'join-panel' },
        h('p', { class: 'join-step' }, 'QR을 찍거나 초대 링크를 열면 이름만 쓰고 바로 들어와요'),
        qr,
        h('p', { class: 'join-url' }, `${location.host}/r/${data.room.code}`),
        inviteBtn(),
        h('p', { class: 'join-step later' }, '주소만 열었다면 이 방 번호를 넣어요'),
        h('p', { class: 'join-code' }, data.room.code),
        h('p', { class: 'dim' }, '들어온 학생 ', lobbyRefs.joined, '명'),
      ),
      h('section', { class: 'assign-panel' },
        h('div', { class: 'assign-head' },
          h('h2', {}, '모둠 편성'),
          teamsStep,
        ),
        h('p', { class: 'dim small' }, '이름을 끌어서 모둠에 놓거나, 이름을 눌러 모둠을 고르세요.'),
        h('h3', { class: 'pool-label' }, '아직 모둠이 없는 학생'),
        lobbyRefs.pool,
        lobbyRefs.cols,
      ),
    ),
    tray(
      h('button', { class: 'btn-chalk', type: 'button', onclick: () => act('autoAssign', { mode: 'unassigned' }) }, '남은 학생 자동 편성'),
      h('button', { class: 'btn-chalk', type: 'button', onclick: () => { if (confirm('모든 학생의 모둠을 무작위로 다시 짤까요?')) act('autoAssign', { mode: 'all' }); } }, '전체 다시 섞기'),
      fullscreenBtn(),
      h('span', { class: 'tray-gap' }),
      lobbyRefs.startBtn,
    ),
  ));
  for (const z of [lobbyRefs.pool]) bindDrop(z);
}

function chip(s) {
  const c = h('button', {
    class: 'chip' + (s.online ? '' : ' off'), type: 'button', draggable: 'true',
    'data-id': s.id, title: s.online ? '접속 중' : '연결 끊김',
    onclick: (e) => openMenu(e.currentTarget, s),
  }, s.name);
  c.addEventListener('dragstart', (e) => { dragging = true; e.dataTransfer.setData('text/plain', s.id); c.classList.add('lift'); });
  c.addEventListener('dragend', () => { dragging = false; c.classList.remove('lift'); render(); });
  return c;
}
function bindDrop(zone) {
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', async (e) => {
    e.preventDefault(); zone.classList.remove('over');
    const id = e.dataTransfer.getData('text/plain');
    const team = zone.dataset.team ? Number(zone.dataset.team) : null;
    const s = data.students.find((x) => x.id === id);
    if (s) { s.team = team; }
    dragging = false;
    patchRoster();
    await act('assign', { studentId: id, team });
  });
}

function openMenu(anchor, s) {
  closeMenu();
  menuOpen = true;
  const m = h('div', { class: 'chip-menu', role: 'menu' },
    h('p', { class: 'chip-menu-name' }, s.name),
    h('div', { class: 'chip-menu-teams' }, Array.from({ length: data.room.teamCount }, (_, i) => i + 1).map((t) =>
      h('button', {
        type: 'button', role: 'menuitem', class: 'team-btn' + (s.team === t ? ' cur' : ''), style: { '--c': TEAM[t].chalk },
        onclick: () => { closeMenu(); s.team = t; patchRoster(); act('assign', { studentId: s.id, team: t }); },
      }, `${t}모둠`))),
    h('div', { class: 'chip-menu-row' },
      s.team ? h('button', { type: 'button', role: 'menuitem', class: 'link', onclick: () => { closeMenu(); s.team = null; patchRoster(); act('assign', { studentId: s.id, team: null }); } }, '모둠에서 빼기') : null,
      h('button', { type: 'button', role: 'menuitem', class: 'link danger', onclick: () => { closeMenu(); if (confirm(`${s.name} 학생을 방에서 내보낼까요? 이미 맞힌 칸은 모둠에 남아요.`)) act('removeStudent', { studentId: s.id }); } }, '방에서 내보내기'),
    ),
  );
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  const left = Math.min(window.innerWidth - m.offsetWidth - 10, Math.max(10, r.left));
  const top = r.bottom + 6 + m.offsetHeight > window.innerHeight ? r.top - m.offsetHeight - 6 : r.bottom + 6;
  Object.assign(m.style, { left: left + 'px', top: top + window.scrollY + 'px' });
  m.querySelector('button')?.focus();
  setTimeout(() => document.addEventListener('pointerdown', outside), 0);
  document.addEventListener('keydown', escClose);
}
function outside(e) { if (!e.target.closest('.chip-menu')) closeMenu(); }
function escClose(e) { if (e.key === 'Escape') closeMenu(); }
function closeMenu() {
  document.querySelectorAll('.chip-menu').forEach((m) => m.remove());
  document.removeEventListener('pointerdown', outside);
  document.removeEventListener('keydown', escClose);
  if (menuOpen) { menuOpen = false; setTimeout(render, 0); }
}

let rosterSig = '';
function patchRoster(force = true) {
  const pool = lobbyRefs.pool, cols = lobbyRefs.cols;
  if (!pool) return;
  const sig = JSON.stringify([data.room.teamCount, data.students.map((s) => [s.id, s.name, s.team, s.online])]);
  if (!force && sig === rosterSig) return;
  rosterSig = sig;
  const un = data.students.filter((s) => !s.team);
  pool.replaceChildren(...(un.length ? un.map(chip) : [h('span', { class: 'dim small' }, data.students.length ? '모두 모둠에 들어갔어요.' : '학생이 들어오면 여기에 이름이 올라와요.')]));
  cols.replaceChildren(...Array.from({ length: data.room.teamCount }, (_, i) => {
    const t = i + 1;
    const members = data.students.filter((s) => s.team === t);
    const col = h('div', { class: 'team-col dropzone', 'data-team': t, style: { '--c': TEAM[t].chalk } },
      h('h3', {}, `${t}모둠`, h('span', { class: 'dim' }, ` ${members.length}명`)),
      h('div', { class: 'team-col-list' }, members.map(chip)),
    );
    bindDrop(col);
    return col;
  }));
}

function patchLobby() {
  lobbyRefs.joined.textContent = data.students.length;
  patchRoster(false);
  const assigned = data.students.filter((s) => s.team).length;
  lobbyRefs.startBtn.disabled = assigned === 0;
  lobbyRefs.startBtn.title = assigned === 0 ? '모둠에 들어간 학생이 있어야 시작할 수 있어요.' : '';
}

async function start() {
  const un = data.students.filter((s) => !s.team).length;
  if (un && !confirm(`아직 모둠이 없는 학생이 ${un}명 있어요. 이 학생들은 모둠이 정해질 때까지 기다려요. 시작할까요?`)) return;
  if (musicOn) bgm.start();
  await act('setStatus', { status: 'playing' });
}

function drawQr(box) {
  try {
    const qr = window.qrcode(0, 'M');
    qr.addData(studentUrl());
    qr.make();
    box.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 0, scalable: true });
  } catch { box.remove(); }
}

// --- race
let raceRefs = {};
function buildRace() {
  raceRefs = { lanes: new Map(), rows: new Map() };
  lastSolved = {};
  finishedSeen = null;
  const n = data.room.teamCount;
  raceRefs.clock = h('span', { class: 'clock' });
  raceRefs.phase = h('span', { class: 'phase' });
  const ticks = [0, 25, 50, 75].map((p) => h('span', { class: 'tick', style: { left: p + '%' } }, p === 0 ? '출발' : `${Math.round(unit.total * p / 100)}칸`));
  ticks.push(h('span', { class: 'tick finish-tick', style: { left: '100%' } }, '결승'));
  const lanes = Array.from({ length: n }, (_, i) => {
    const t = i + 1;
    const trail = h('span', { class: 'trail' });
    const runner = h('span', { class: 'runner' }, h('span', { class: 'runner-num' }, t));
    const flag = h('span', { class: 'flag' });
    const score = h('span', { class: 'lane-score' });
    const members = h('span', { class: 'lane-members' });
    const lane = h('button', {
      class: 'track-lane', type: 'button', style: { '--c': TEAM[t].chalk },
      'aria-label': `${t}모둠 자세히 보기`,
      onclick: () => openTeam(t),
    },
      h('span', { class: 'lane-label' }, h('span', { class: 'lane-team' }, `${t}모둠`), members),
      h('span', { class: 'lane-run' }, trail, runner, flag),
      score,
    );
    raceRefs.lanes.set(t, { lane, trail, runner, flag, score, members });
    return lane;
  });
  raceRefs.table = h('tbody');
  raceRefs.feed = h('ol', { class: 'feed' });
  raceRefs.showRace = h('input', { type: 'checkbox', id: 'show-race', onchange: (e) => act('setShowRace', { showRace: e.target.checked }) });
  raceRefs.endBtn = h('button', { class: 'btn-chalk primary', type: 'button', onclick: toggleEnd });
  raceRefs.musicBtn = h('button', { class: 'btn-chalk music-btn', type: 'button', onclick: () => setMusic(!bgm.playing) });
  raceRefs.roster = showRoster ? h('section', { class: 'roster-drawer' }) : null;

  app.replaceChildren(h('div', { class: 'board race' },
    topLine(h('div', { class: 'race-meta' }, raceRefs.phase, raceRefs.clock)),
    h('section', { class: 'track', 'aria-label': '모둠별 달리기 경주' },
      h('div', { class: 'track-ticks', 'aria-hidden': 'true' }, h('span', { class: 'lane-label' }), h('span', { class: 'lane-run' }, ticks), h('span', { class: 'lane-score' })),
      lanes,
    ),
    raceRefs.roster,
    h('div', { class: 'below' },
      h('section', { class: 'teams-table' },
        h('h2', {}, '모둠별 기록'),
        h('table', {},
          h('thead', {}, h('tr', {},
            h('th', { scope: 'col' }, '모둠'), h('th', { scope: 'col' }, '구성원과 맞힌 칸'),
            h('th', { scope: 'col', class: 'num' }, '칸'), h('th', { scope: 'col', class: 'num' }, '힌트'),
            h('th', { scope: 'col', class: 'num' }, '오답 시도'), h('th', { scope: 'col' }, '가지별 진행'),
          )),
          raceRefs.table,
        ),
      ),
      h('section', { class: 'feed-panel' }, h('h2', {}, '방금 맞힌 칸'), raceRefs.feed),
    ),
    tray(
      raceRefs.endBtn,
      h('button', { class: 'btn-chalk', type: 'button', onclick: () => { showRoster = !showRoster; built = ''; render(); } }, showRoster ? '모둠 편성 닫기' : '모둠 편성 열기'),
      h('button', { class: 'btn-chalk', type: 'button', onclick: openKey }, '정답 보기'),
      inviteBtn(),
      h('label', { class: 'check', for: 'show-race' }, raceRefs.showRace, '학생 화면에도 경주 보이기'),
      h('span', { class: 'tray-gap' }),
      raceRefs.musicBtn,
      fullscreenBtn(),
    ),
  ));
  if (raceRefs.roster) {
    lobbyRefs = { pool: h('div', { class: 'pool dropzone', 'data-team': '' }), cols: h('div', { class: 'team-cols' }) };
    bindDrop(lobbyRefs.pool);
    raceRefs.roster.append(
      h('p', { class: 'dim small' }, '늦게 온 학생을 모둠에 넣거나 옮길 수 있어요. 옮겨도 이미 맞힌 칸은 원래 모둠에 남아요.'),
      h('h3', { class: 'pool-label' }, '아직 모둠이 없는 학생'), lobbyRefs.pool, lobbyRefs.cols,
    );
    rosterSig = '';
  } else lobbyRefs = {};
}

async function toggleEnd() {
  if (data.room.status === 'playing') {
    if (!confirm('활동을 끝낼까요? 학생들은 더 입력할 수 없고, 채운 칸은 그대로 남아요.')) return;
    await act('setStatus', { status: 'ended' });
  } else {
    if (musicOn) bgm.start();
    await act('setStatus', { status: 'playing' });
  }
}

function patchRace() {
  const { room, teams, students, feed, credit } = data;
  const total = unit.total;
  const playing = room.status === 'playing';
  raceRefs.phase.textContent = playing ? '진행 중' : '끝남';
  raceRefs.endBtn.textContent = playing ? '활동 끝내기' : '다시 이어서 하기';
  raceRefs.showRace.checked = room.showRace;
  const end = room.endedAt && !playing ? Date.parse(room.endedAt) : Date.now() + clockOffset;
  raceRefs.clock.textContent = room.startedAt ? fmtElapsed(end - Date.parse(room.startedAt)) : '';

  const rank = rankTeams(teams, (t) => t.solved.length);
  const leader = Math.max(0, ...teams.map((t) => t.solved.length));

  // music: speeds up as the leader nears the finish, stops when the activity ends
  bgm.setIntensity(leader / total);
  if (!playing) bgm.stop();
  const doneNow = new Set(teams.filter((t) => t.finishedAt).map((t) => t.team));
  if (finishedSeen && [...doneNow].some((x) => !finishedSeen.has(x))) bgm.finishJingle();
  finishedSeen = doneNow;
  patchMusicBtn();
  const started = room.startedAt ? Date.parse(room.startedAt) : 0;
  for (const t of teams) {
    const L = raceRefs.lanes.get(t.team);
    if (!L) continue;
    const n = t.solved.length;
    const pct = (n / total) * 100;
    L.trail.style.width = pct + '%';
    L.runner.style.left = pct + '%';
    L.score.replaceChildren(h('b', {}, n), ` / ${total}`);
    L.lane.classList.toggle('done', !!t.finishedAt);
    L.lane.classList.toggle('lead', n > 0 && n === leader && !t.finishedAt);
    L.flag.textContent = t.finishedAt ? `${rank[t.team]}등 ${fmtElapsed(Date.parse(t.finishedAt) - started)}` : '';
    const mem = students.filter((s) => s.team === t.team);
    L.members.textContent = mem.length ? mem.map((s) => s.name).join(' ') : '학생 없음';
    if (lastSolved[t.team] != null && n > lastSolved[t.team]) {
      L.runner.classList.remove('bump'); void L.runner.offsetWidth; L.runner.classList.add('bump');
    }
    lastSolved[t.team] = n;
  }

  // table
  const rows = teams.map((t) => {
    const mem = students.filter((s) => s.team === t.team);
    const branches = unit.branches.map((b, i) => {
      const got = b.qs.filter((q) => t.solved.includes(q)).length;
      const first = i > 0 && b.eraIdx !== unit.branches[i - 1].eraIdx;
      return h('span', { class: 'bseg' + (first ? ' era-start' : ''), title: `${i + 1}. ${b.title} ${got}/${b.qs.length}` },
        h('span', { style: { height: (got / b.qs.length) * 100 + '%' } }));
    });
    return h('tr', { style: { '--c': TEAM[t.team].chalk }, onclick: () => openTeam(t.team), tabindex: '0',
      onkeydown: (e) => { if (e.key === 'Enter') openTeam(t.team); } },
      h('th', { scope: 'row' }, h('span', { class: 'swatch' }), `${t.team}모둠`, h('span', { class: 'rank' }, t.solved.length ? ` ${rank[t.team]}위` : '')),
      h('td', {}, h('span', { class: 'members' }, mem.length ? mem.map((s) => {
        const c = credit.find((x) => x.team === t.team && x.by_name === s.name);
        return h('span', { class: 'mem' + (s.online ? ' on' : '') }, s.name, h('small', {}, c ? ` ${c.n}` : ' 0'));
      }) : h('span', { class: 'dim' }, '없음'))),
      h('td', { class: 'num' }, t.solved.length),
      h('td', { class: 'num' }, `${t.hintsUsed}/${room.hintLimit}`),
      h('td', { class: 'num' }, t.wrong),
      h('td', {}, h('span', { class: 'bsegs' }, branches)),
    );
  });
  raceRefs.table.replaceChildren(...rows);

  const now = Date.now() + clockOffset;
  raceRefs.feed.replaceChildren(...(feed.length ? feed.slice(0, 10).map((f) => {
    const sec = Math.max(0, Math.round((now - Date.parse(f.at)) / 1000));
    const ago = sec < 10 ? '방금' : sec < 60 ? `${sec}초 전` : `${Math.floor(sec / 60)}분 전`;
    return h('li', { style: { '--c': TEAM[f.team].chalk } },
      h('span', { class: 'feed-team' }, `${f.team}모둠`), ` ${f.by_name}, ${f.qid}번`, h('span', { class: 'dim' }, ` ${ago}`));
  }) : [h('li', { class: 'dim' }, '아직 맞힌 칸이 없어요.')]));

  if (lobbyRefs.pool) patchRoster(false);
}

// --- dialogs
function openDialog(...content) {
  dlg.replaceChildren(h('div', { class: 'dlg-body' }, ...content,
    h('form', { method: 'dialog', class: 'dlg-close' }, h('button', { class: 'btn-chalk' }, '닫기'))));
  dlg.showModal();
}

let keyCache = null;
async function getKey() {
  keyCache ||= (await act('answerKey')).answers;
  return keyCache;
}

async function openKey() {
  const key = await getKey();
  openDialog(
    h('h2', {}, `${unit.title} 정답`),
    unit.eras.map((era) => h('section', { class: 'dlg-era' },
      h('h3', { class: 'dlg-era-title' }, era.title),
      h('div', { class: 'key-grid' }, unit.branches.filter((b) => b.era === era).map((b) => h('section', {},
        h('h4', {}, `${unit.branches.indexOf(b) + 1}. ${b.title}`),
        h('ol', {}, b.qs.map((q) => h('li', { value: q }, key[q]))),
      ))),
    )),
  );
}

async function openTeam(team) {
  const [detail, key] = await Promise.all([act('teamDetail', { team }), getKey()]);
  const solved = new Map(detail.answers.map((a) => [a.qid, a]));
  const hinted = new Set(detail.hints);
  const t = data.teams.find((x) => x.team === team);
  openDialog(
    h('h2', { style: { '--c': TEAM[team].chalk } }, h('span', { class: 'swatch' }), `${team}모둠 마인드맵`),
    h('p', { class: 'dim' }, `${solved.size} / ${unit.total}칸, 힌트 ${t?.hintsUsed ?? 0}개 사용, 오답 시도 ${t?.wrong ?? 0}번. 빈 칸에는 정답이 흐리게 보여요.`),
    unit.eras.map((era) => h('section', { class: 'dlg-era' },
      h('h3', { class: 'dlg-era-title' }, era.title),
      h('div', { class: 'team-map', style: { '--c': TEAM[team].chalk } }, unit.branches.filter((b) => b.era === era).map((b) => h('section', {},
      h('h4', { class: 'tm-branch' }, `${unit.branches.indexOf(b) + 1}. ${b.title}`),
      b.sections.map((s) => h('div', { class: 'tm-sec' },
        h('h4', {}, s.title),
        s.lines.map((line) => h('p', {}, line.map((p) => {
          if (!p.q) return p.t;
          const a = solved.get(p.q);
          if (a) return h('span', { class: 'tm-ok', title: `${a.by_name}가 맞힘` }, h('sup', {}, p.q), a.value);
          return h('span', { class: 'tm-miss' + (hinted.has(p.q) ? ' hinted' : '') }, h('sup', {}, p.q), key[p.q]);
        }))),
      )),
    ))),
    )),
  );
}

// ---------------------------------------------------------------- boot
async function boot() {
  units = await loadUnits();
  const m = location.hash.slice(1).match(/^(\d{4})\.([a-z0-9]+)$/);
  loop?.stop();
  built = ''; data = null; keyCache = null; unit = null;
  if (!m) { auth = null; setupView(); return; }
  auth = { code: m[1], key: m[2] };
  app.replaceChildren(h('div', { class: 'board setup' }, h('p', {}, '방을 여는 중이에요.')));
  loop = poller(tick, 1500);
  const u = rooms().find((r) => r.code === auth.code);
  if (!u) rememberRoom({ ...auth, at: Date.now() });
}
window.addEventListener('hashchange', boot);
setInterval(() => { if (data && data.room.status !== 'lobby' && raceRefs.clock) patchRace(); }, 1000);
boot();
