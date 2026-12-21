# 역사 마인드맵 달리기

5학년 2학기 사회(선사·고조선 / 고대 / 고려~대한 제국 / 일제 강점기~6·25 전쟁)를 한 장으로 합친 마인드맵(가지 25개, 빈칸 242개)의 빈칸을 모둠별로 함께 채우고, 교사 화면에서 모둠별 진행을 경주로 보는 웹앱.

- 학생: `/` 에서 방 번호와 이름 입력 → 교사가 모둠 편성 → 모둠이 같은 마인드맵을 함께 채움
- 교사: `/teacher` 에서 범위(기본 2학기 전체)와 모둠 수를 골라 방 생성 → 편성 → 시작 → 경주 대시보드
- 힌트: 모둠당 30개 공유(초성), 정답은 서버에서만 판정

## 구조
- `public/` 정적 화면 (`index.html` 학생, `teacher.html` 교사)
- `api/rpc.js` Vercel 함수 하나로 모든 요청 처리
- `lib/api.js` 동작, `lib/db.js` Postgres(Neon) 연결과 테이블 자동 생성
- `lib/answers.json` 정답(서버 전용), `public/units.json` 빈칸 구조(정답 없음)

## 배포
Vercel 프로젝트에 Neon Postgres를 연결하면 `DATABASE_URL` 이 자동으로 들어가고, 첫 요청 때 테이블이 만들어진다.

## 로컬 실행
`npm install && npm run dev` (DATABASE_URL 없으면 메모리 DB 사용)
