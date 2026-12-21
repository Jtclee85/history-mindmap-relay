import { q } from './db.js';
import { readFileSync } from 'node:fs';

const DATA = JSON.parse(readFileSync(new URL('./answers.json', import.meta.url), 'utf8'));
const ANS = DATA.answers;                 // qid -> { a, alt }
const ERA_IDS = Object.keys(DATA.eras);   // chronological order
const ONLINE_SEC = 12;
const MAX_TEAMS = 8;

// A room's "unit" is a comma list of era ids, e.g. "prehistory,ancient".
const scopes = new Map();
function scope(unit) {
  if (!scopes.has(unit)) {
    const want = String(unit || '').split(',');
    const eras = ERA_IDS.filter((e) => want.includes(e));
    const qset = new Set(eras.flatMap((e) => DATA.eras[e]));
    scopes.set(unit, { eras, qset, total: qset.size });
  }
  return scopes.get(unit);
}
function cleanUnit(eras) {
  const list = Array.isArray(eras) ? eras : String(eras || '').split(',');
  const picked = ERA_IDS.filter((e) => list.includes(e));
  return (picked.length ? picked : ERA_IDS).join(',');
}

class Fail extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const normalize = (s) => String(s ?? '').normalize('NFKC').replace(/\s+/g, '').trim();
function isCorrect(unit, qid, value) {
  const item = ANS[qid];
  if (!item || !scope(unit).qset.has(qid)) return false;
  const v = normalize(value);
  return [item.a, ...item.alt].some((a) => normalize(a) === v);
}
function chosung(word) {
  return [...word].map((c) => {
    const k = c.charCodeAt(0) - 0xac00;
    if (k >= 0 && k < 11172) return 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'[Math.floor(k / 588)];
    if (/[0-9]/.test(c)) return '□';
    return c;
  }).join('');
}
const token = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
const cleanName = (s) => String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, 12);

async function room(code) {
  const [r] = await q('SELECT * FROM mm_rooms WHERE code=$1', [String(code ?? '')]);
  if (!r) throw new Fail('no_room', '그 번호의 방이 없어요. 선생님이 알려 준 번호를 다시 확인해 주세요.');
  return r;
}
async function teacherRoom({ code, key }) {
  const r = await room(code);
  if (r.teacher_key !== key) throw new Fail('forbidden', '이 방의 교사 화면 주소가 아니에요.');
  return r;
}
async function student({ code, studentId }) {
  const r = await room(code);
  const [s] = await q('SELECT * FROM mm_students WHERE id=$1 AND room=$2', [String(studentId ?? ''), r.code]);
  if (!s) throw new Fail('gone', '방에서 나가졌어요. 이름을 다시 입력해 들어와 주세요.');
  return { r, s };
}
function publicRoom(r) {
  return {
    code: r.code, unit: r.unit, eras: scope(r.unit).eras, teamCount: r.team_count, status: r.status,
    showRace: r.show_race, hintLimit: r.hint_limit, total: scope(r.unit).total,
    startedAt: r.started_at, endedAt: r.ended_at,
  };
}
async function raceRows(r) {
  const rows = await q(
    `SELECT t.team, t.hints_used, t.wrong, t.finished_at,
            COALESCE((SELECT array_agg(a.qid) FROM mm_answers a WHERE a.room=t.room AND a.team=t.team), '{}') AS qids
       FROM mm_teams t WHERE t.room=$1 ORDER BY t.team`, [r.code]);
  return rows.map((t) => ({
    team: t.team, hintsUsed: t.hints_used, wrong: t.wrong,
    finishedAt: t.finished_at, solved: (t.qids || []).map(Number),
  }));
}

const actions = {
  // ---------- teacher ----------
  async createRoom({ eras, teamCount }) {
    const unit = cleanUnit(eras);
    const n = Math.max(2, Math.min(MAX_TEAMS, parseInt(teamCount, 10) || 4));
    await q(`DELETE FROM mm_rooms WHERE created_at < now() - interval '3 days'`);
    const key = token(24);
    for (let i = 0; i < 30; i++) {
      const code = String(1000 + Math.floor(Math.random() * 9000));
      const ins = await q(
        `INSERT INTO mm_rooms(code, teacher_key, unit, team_count) VALUES ($1,$2,$3,$4)
         ON CONFLICT (code) DO NOTHING RETURNING code`, [code, key, unit, n]);
      if (ins.length) {
        for (let t = 1; t <= n; t++) await q('INSERT INTO mm_teams(room, team) VALUES ($1,$2)', [code, t]);
        return { code, key };
      }
    }
    throw new Fail('busy', '방 번호를 만들지 못했어요. 다시 눌러 주세요.');
  },

  async teacherState(p) {
    const r = await teacherRoom(p);
    const students = await q(
      `SELECT id, name, team, branch, (last_seen > now() - interval '${ONLINE_SEC} seconds') AS online
         FROM mm_students WHERE room=$1 ORDER BY joined_at`, [r.code]);
    const feed = await q(
      `SELECT team, qid, by_name, at FROM mm_answers WHERE room=$1 ORDER BY at DESC LIMIT 14`, [r.code]);
    const credit = await q(
      `SELECT team, by_name, count(*)::int AS n FROM mm_answers WHERE room=$1 GROUP BY team, by_name`, [r.code]);
    return { room: publicRoom(r), students, teams: await raceRows(r), feed, credit, now: new Date().toISOString() };
  },

  async assign(p) {
    const r = await teacherRoom(p);
    const team = p.team == null ? null : parseInt(p.team, 10);
    if (team !== null && !(team >= 1 && team <= r.team_count)) throw new Fail('bad_team', '없는 모둠이에요.');
    await q('UPDATE mm_students SET team=$1 WHERE id=$2 AND room=$3', [team, String(p.studentId), r.code]);
    return { ok: true };
  },

  async autoAssign(p) {
    const r = await teacherRoom(p);
    const all = await q('SELECT id, team FROM mm_students WHERE room=$1 ORDER BY joined_at', [r.code]);
    const reshuffle = p.mode === 'all';
    const sizes = Array(r.team_count + 1).fill(0);
    const pool = [];
    for (const s of all) {
      if (!reshuffle && s.team) sizes[s.team]++;
      else pool.push(s.id);
    }
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    for (const id of pool) {
      let best = 1;
      for (let t = 2; t <= r.team_count; t++) if (sizes[t] < sizes[best]) best = t;
      sizes[best]++;
      await q('UPDATE mm_students SET team=$1 WHERE id=$2', [best, id]);
    }
    return { ok: true };
  },

  async setTeamCount(p) {
    const r = await teacherRoom(p);
    if (r.status !== 'lobby') throw new Fail('started', '활동을 시작한 뒤에는 모둠 수를 바꿀 수 없어요.');
    const n = Math.max(2, Math.min(MAX_TEAMS, parseInt(p.teamCount, 10) || r.team_count));
    for (let t = r.team_count + 1; t <= n; t++) {
      await q('INSERT INTO mm_teams(room, team) VALUES ($1,$2) ON CONFLICT DO NOTHING', [r.code, t]);
    }
    await q('DELETE FROM mm_teams WHERE room=$1 AND team>$2', [r.code, n]);
    await q('UPDATE mm_students SET team=NULL WHERE room=$1 AND team>$2', [r.code, n]);
    await q('UPDATE mm_rooms SET team_count=$1 WHERE code=$2', [n, r.code]);
    return { ok: true };
  },

  async setStatus(p) {
    const r = await teacherRoom(p);
    if (p.status === 'playing') {
      await q(`UPDATE mm_rooms SET status='playing', started_at=COALESCE(started_at, now()), ended_at=NULL WHERE code=$1`, [r.code]);
    } else if (p.status === 'ended') {
      await q(`UPDATE mm_rooms SET status='ended', ended_at=now() WHERE code=$1`, [r.code]);
    } else throw new Fail('bad_status', '알 수 없는 상태예요.');
    return { ok: true };
  },

  async setShowRace(p) {
    const r = await teacherRoom(p);
    await q('UPDATE mm_rooms SET show_race=$1 WHERE code=$2', [!!p.showRace, r.code]);
    return { ok: true };
  },

  async removeStudent(p) {
    const r = await teacherRoom(p);
    await q('DELETE FROM mm_students WHERE id=$1 AND room=$2', [String(p.studentId), r.code]);
    return { ok: true };
  },

  async teamDetail(p) {
    const r = await teacherRoom(p);
    const team = parseInt(p.team, 10);
    const answers = await q('SELECT qid, value, by_name FROM mm_answers WHERE room=$1 AND team=$2', [r.code, team]);
    const hints = await q('SELECT qid FROM mm_hints WHERE room=$1 AND team=$2', [r.code, team]);
    return { answers, hints: hints.map((h) => h.qid) };
  },

  async answerKey(p) {
    const r = await teacherRoom(p);
    const out = {};
    for (const qid of scope(r.unit).qset) out[qid] = ANS[qid].a;
    return { answers: out };
  },

  // ---------- student ----------
  async join({ code, name, studentId }) {
    const r = await room(code);
    const nm = cleanName(name);
    if (!nm) throw new Fail('no_name', '이름을 입력해 주세요.');
    if (studentId) {
      const [s] = await q('SELECT id FROM mm_students WHERE id=$1 AND room=$2', [String(studentId), r.code]);
      if (s) {
        await q('UPDATE mm_students SET name=$1, last_seen=now() WHERE id=$2', [nm, s.id]);
        return { studentId: s.id, code: r.code };
      }
    }
    const [same] = await q('SELECT id FROM mm_students WHERE room=$1 AND name=$2', [r.code, nm]);
    if (same) {
      await q('UPDATE mm_students SET last_seen=now() WHERE id=$1', [same.id]);
      return { studentId: same.id, code: r.code };
    }
    const id = token(16);
    await q('INSERT INTO mm_students(id, room, name) VALUES ($1,$2,$3)', [id, r.code, nm]);
    return { studentId: id, code: r.code };
  },

  async studentState(p) {
    const { r, s } = await student(p);
    const branch = Number.isInteger(p.branch) ? p.branch : null;
    await q('UPDATE mm_students SET last_seen=now(), branch=$1 WHERE id=$2', [branch, s.id]);
    const out = { room: publicRoom(r), me: { id: s.id, name: s.name, team: s.team } };
    if (s.team) {
      out.mates = await q(
        `SELECT id, name, branch, (last_seen > now() - interval '${ONLINE_SEC} seconds') AS online
           FROM mm_students WHERE room=$1 AND team=$2 ORDER BY joined_at`, [r.code, s.team]);
      out.answers = await q('SELECT qid, value, by_name FROM mm_answers WHERE room=$1 AND team=$2', [r.code, s.team]);
      const hints = await q('SELECT qid FROM mm_hints WHERE room=$1 AND team=$2', [r.code, s.team]);
      out.hints = Object.fromEntries(hints.map((h) => [h.qid, chosung(ANS[h.qid].a)]));
      const [t] = await q('SELECT hints_used FROM mm_teams WHERE room=$1 AND team=$2', [r.code, s.team]);
      out.hintsUsed = t ? t.hints_used : 0;
    }
    if (r.status !== 'lobby' && r.show_race) {
      out.race = (await raceRows(r)).map((t) => ({ team: t.team, solved: t.solved.length, finishedAt: t.finishedAt }));
    }
    return out;
  },

  async submit(p) {
    const { r, s } = await student(p);
    if (r.status !== 'playing') throw new Fail('not_playing', r.status === 'ended' ? '활동이 끝났어요.' : '아직 시작 전이에요.');
    if (!s.team) throw new Fail('no_team', '아직 모둠이 정해지지 않았어요.');
    const qid = parseInt(p.qid, 10);
    if (!scope(r.unit).qset.has(qid)) throw new Fail('bad_q', '없는 빈칸이에요.');
    const [done] = await q('SELECT value, by_name FROM mm_answers WHERE room=$1 AND team=$2 AND qid=$3', [r.code, s.team, qid]);
    if (done) return { correct: true, already: true, by: done.by_name };
    if (!isCorrect(r.unit, qid, p.value)) {
      await q('UPDATE mm_teams SET wrong=wrong+1 WHERE room=$1 AND team=$2', [r.code, s.team]);
      return { correct: false };
    }
    const value = String(p.value).trim().slice(0, 40);
    const ins = await q(
      `INSERT INTO mm_answers(room, team, qid, value, by_name) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT DO NOTHING RETURNING qid`, [r.code, s.team, qid, value, s.name]);
    const [{ n }] = await q('SELECT count(*)::int AS n FROM mm_answers WHERE room=$1 AND team=$2', [r.code, s.team]);
    let finished = false;
    if (n >= scope(r.unit).total) {
      const f = await q(
        'UPDATE mm_teams SET finished_at=now() WHERE room=$1 AND team=$2 AND finished_at IS NULL RETURNING team', [r.code, s.team]);
      finished = f.length > 0;
    }
    return { correct: true, already: ins.length === 0, finished };
  },

  async hint(p) {
    const { r, s } = await student(p);
    if (r.status !== 'playing') throw new Fail('not_playing', '활동 중에만 힌트를 볼 수 있어요.');
    if (!s.team) throw new Fail('no_team', '아직 모둠이 정해지지 않았어요.');
    const qid = parseInt(p.qid, 10);
    const item = scope(r.unit).qset.has(qid) ? ANS[qid] : null;
    if (!item) throw new Fail('bad_q', '없는 빈칸이에요.');
    const [done] = await q('SELECT 1 FROM mm_answers WHERE room=$1 AND team=$2 AND qid=$3', [r.code, s.team, qid]);
    if (done) throw new Fail('solved', '이미 모둠이 맞힌 빈칸이에요.');
    const [had] = await q('SELECT 1 FROM mm_hints WHERE room=$1 AND team=$2 AND qid=$3', [r.code, s.team, qid]);
    if (had) return { hint: chosung(item.a), charged: false };
    const got = await q(
      `WITH spend AS (
         UPDATE mm_teams SET hints_used = hints_used + 1
          WHERE room=$1 AND team=$2 AND hints_used < $4
            AND NOT EXISTS (SELECT 1 FROM mm_hints WHERE room=$1 AND team=$2 AND qid=$3)
          RETURNING room)
       INSERT INTO mm_hints(room, team, qid, by_name) SELECT $1, $2, $3, $5 FROM spend
       ON CONFLICT DO NOTHING RETURNING qid`, [r.code, s.team, qid, r.hint_limit, s.name]);
    if (!got.length) {
      const [again] = await q('SELECT 1 FROM mm_hints WHERE room=$1 AND team=$2 AND qid=$3', [r.code, s.team, qid]);
      if (again) return { hint: chosung(item.a), charged: false };
      throw new Fail('no_hints', `모둠 힌트 ${r.hint_limit}개를 모두 썼어요.`);
    }
    return { hint: chosung(item.a), charged: true };
  },
};

export async function handle(body) {
  const fn = actions[body?.action];
  if (!fn) return { status: 400, body: { error: 'bad_action', message: '알 수 없는 요청이에요.' } };
  try {
    return { status: 200, body: await fn(body) };
  } catch (e) {
    if (e instanceof Fail) return { status: 400, body: { error: e.code, message: e.message } };
    console.error(e);
    if (String(e?.message).startsWith('DATABASE_URL')) {
      return { status: 503, body: { error: 'no_db', message: '아직 데이터베이스가 연결되지 않았어요. Vercel 프로젝트에 Neon을 연결해 주세요.' } };
    }
    return { status: 500, body: { error: 'server', message: '서버에 잠시 문제가 생겼어요. 잠깐 뒤 다시 해 주세요.' } };
  }
}
