import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * 스키마 변경 목록. 순서대로 한 번씩만 적용하고, 적용한 개수를 SQLite user_version에 기록한다.
 * 이미 merge된 항목은 고치지 않고 뒤에 새 항목을 더한다.
 */
export const MIGRATIONS: readonly string[] = [
  `CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  `CREATE TABLE messages (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
     text TEXT NOT NULL,
     bot_id TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE INDEX messages_bot ON messages(bot_id, id);
   CREATE TABLE usage (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     kind TEXT NOT NULL,
     model TEXT NOT NULL,
     input_tokens INTEGER NOT NULL,
     output_tokens INTEGER NOT NULL,
     cache_read_tokens INTEGER NOT NULL,
     cost_usd REAL NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE INDEX usage_time ON usage(created_at);`,
  `CREATE TABLE memories (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     content TEXT NOT NULL,
     category TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );`,
  `CREATE TABLE bots (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     title TEXT NOT NULL,
     description TEXT NOT NULL,
     system_prompt TEXT NOT NULL,
     tools TEXT NOT NULL,
     model TEXT NOT NULL,
     builtin INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE TABLE tasks (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     bot_id TEXT NOT NULL,
     from_bot_id TEXT NOT NULL,
     title TEXT NOT NULL,
     input TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('running', 'waiting_approval', 'done', 'failed')),
     result TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX tasks_status ON tasks(status, id);`,
  // 5: 회원과 사람별 분리. 그전 데이터는 첫 가입자(id 1) 것으로 둔다.
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     email TEXT NOT NULL UNIQUE COLLATE NOCASE,
     name TEXT NOT NULL,
     password_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE TABLE sessions (
     token_hash TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     device TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     last_used_at INTEGER NOT NULL
   );
   ALTER TABLE messages ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE usage ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE memories ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE tasks ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
   CREATE TABLE bots_v5 (
     user_id INTEGER NOT NULL,
     id TEXT NOT NULL,
     name TEXT NOT NULL,
     title TEXT NOT NULL,
     description TEXT NOT NULL,
     system_prompt TEXT NOT NULL,
     tools TEXT NOT NULL,
     model TEXT NOT NULL,
     builtin INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (user_id, id)
   );
   INSERT INTO bots_v5 SELECT 1, id, name, title, description, system_prompt, tools, model, builtin, created_at, updated_at FROM bots;
   DROP TABLE bots;
   ALTER TABLE bots_v5 RENAME TO bots;
   -- 회원별 작업 폴더로 바뀌어 예전 세션은 이어 갈 수 없다. 비우고 새로 시작한다(대화 기록은 messages에 남는다).
   DELETE FROM kv WHERE k LIKE 'session:%';
   DROP INDEX messages_bot;
   CREATE INDEX messages_user_bot ON messages(user_id, bot_id, id);
   CREATE INDEX usage_user_time ON usage(user_id, created_at);
   CREATE INDEX memories_user ON memories(user_id, updated_at);
   CREATE INDEX tasks_user ON tasks(user_id, id);`,
  // 6: 대화 실행(사용자 메시지 하나에 답하기)의 진행 상태
  `CREATE TABLE runs (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     bot_id TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
     user_message_id INTEGER NOT NULL,
     reply_message_id INTEGER,
     error TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX runs_user_status ON runs(user_id, status, id);`,
  // 7: 도구 승인 요청, 봇 도구를 이름 목록에서 {name, level} 목록으로(그때의 기본 단계: 쓰기 도구는 ask)
  `CREATE TABLE approvals (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     run_id INTEGER NOT NULL,
     bot_id TEXT NOT NULL,
     tool TEXT NOT NULL,
     input TEXT NOT NULL,
     reason TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'expired')),
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     decided_at INTEGER
   );
   CREATE INDEX approvals_user_status ON approvals(user_id, status, id);
   UPDATE bots SET tools = (
     SELECT json_group_array(json_object(
       'name', value,
       'level', CASE WHEN value IN ('Write', 'Edit') THEN 'ask' ELSE 'always' END))
     FROM json_each(bots.tools)
   );`,
  // 8: 로그인 세션마다 하나씩 두는 푸시 토큰. 로그아웃(세션 삭제)하면 함께 지워진다.
  `CREATE TABLE push_tokens (
     token TEXT PRIMARY KEY,
     session_hash TEXT NOT NULL UNIQUE REFERENCES sessions(token_hash) ON DELETE CASCADE,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at INTEGER NOT NULL
   );
   CREATE INDEX push_tokens_user ON push_tokens(user_id);`,
  // 9: 정해 둔 때에 봇이 지시를 실행하는 루틴과 그 실행 기록. 대화·실행에 어디서 시작했는지(source)를 남긴다.
  `CREATE TABLE routines (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     bot_id TEXT NOT NULL,
     name TEXT NOT NULL,
     instruction TEXT NOT NULL,
     schedule TEXT NOT NULL,
     quiet INTEGER NOT NULL DEFAULT 0,
     enabled INTEGER NOT NULL DEFAULT 1,
     end_at INTEGER,
     next_run_at INTEGER,
     last_run_at INTEGER,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX routines_due ON routines(enabled, next_run_at);
   CREATE INDEX routines_user ON routines(user_id, bot_id);
   CREATE TABLE routine_runs (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     routine_id INTEGER NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
     run_id INTEGER,
     status TEXT NOT NULL CHECK (status IN ('running', 'done', 'silent', 'failed', 'skipped')),
     note TEXT,
     created_at INTEGER NOT NULL
   );
   CREATE INDEX routine_runs_routine ON routine_runs(routine_id, id);
   ALTER TABLE runs ADD COLUMN source TEXT NOT NULL DEFAULT 'chat';
   ALTER TABLE messages ADD COLUMN source TEXT NOT NULL DEFAULT 'chat';`,
  // 10: 회원 전체 설정(먼저 말 걸기의 조용한 시간과 하루 상한). 행이 없으면 기본값을 쓴다.
  //     봇이 먼저 시작한 실행(예약된 때가 되어 돈 루틴)을 표시해 하루 상한을 센다. 사용자가 누른 지금 실행은 0이다.
  `CREATE TABLE user_settings (
     user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     quiet_start TEXT NOT NULL DEFAULT '23:00',
     quiet_end TEXT NOT NULL DEFAULT '08:00',
     daily_proactive_max INTEGER NOT NULL DEFAULT 6
   );
   ALTER TABLE runs ADD COLUMN proactive INTEGER NOT NULL DEFAULT 0;`,
  // 11: 루틴 종류. task는 때가 되면 바로 지시를 보내고, check는 가벼운 모델이 지금 말할 게 있는지 먼저 판단한다.
  `ALTER TABLE routines ADD COLUMN kind TEXT NOT NULL DEFAULT 'task';`,
  // 12: 관리자가 회원마다 따로 정한 하루 사용 한도(USD 환산). 행이 없으면 서버 기본값, daily_usd가 NULL이면 한도 없음.
  `CREATE TABLE usage_limits (
     user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     daily_usd REAL,
     updated_at INTEGER NOT NULL
   );`,
  // 13: 비밀 보관함(회원별 데이터 키, 암호화한 비밀)과 바깥 서비스 연결(MCP), 봇별로 고른 연결.
  //     봉인 값(BLOB)은 형식 1바이트 | IV 12바이트 | 인증 태그 16바이트 | 암호문이다(modules/vault/service.ts).
  `CREATE TABLE user_keys (
     user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     key_version INTEGER NOT NULL,
     wrapped_dek BLOB NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE TABLE secrets (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     sealed BLOB NOT NULL,
     hint TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (user_id, name)
   );
   CREATE TABLE connections (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     kind TEXT NOT NULL,
     name TEXT NOT NULL,
     url TEXT NOT NULL,
     auth_header TEXT,
     secret_name TEXT,
     enabled INTEGER NOT NULL DEFAULT 1,
     tools_json TEXT,
     tools_fetched_at INTEGER,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX connections_user ON connections(user_id, id);
   CREATE TABLE bot_connections (
     user_id INTEGER NOT NULL,
     bot_id TEXT NOT NULL,
     connection_id INTEGER NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
     PRIMARY KEY (user_id, bot_id, connection_id),
     FOREIGN KEY (user_id, bot_id) REFERENCES bots(user_id, id) ON DELETE CASCADE
   );
   CREATE INDEX bot_connections_connection ON bot_connections(connection_id);`,
  // 14: 단톡방(나와 여러 봇). 방 메시지는 방마다 seq로 순서를 지킨다. 방에서 돈 실행은 room_id를 남기고,
  //     그 실행의 user_message_id·reply_message_id는 방 메시지 seq다.
  `CREATE TABLE rooms (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX rooms_user ON rooms(user_id, id);
   CREATE TABLE room_members (
     room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
     user_id INTEGER NOT NULL,
     bot_id TEXT NOT NULL,
     position INTEGER NOT NULL,
     PRIMARY KEY (room_id, bot_id),
     FOREIGN KEY (user_id, bot_id) REFERENCES bots(user_id, id) ON DELETE CASCADE
   );
   CREATE TABLE room_messages (
     room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
     seq INTEGER NOT NULL,
     role TEXT NOT NULL CHECK (role IN ('user', 'bot', 'system')),
     bot_id TEXT,
     text TEXT NOT NULL,
     reply_to INTEGER,
     run_id INTEGER,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (room_id, seq)
   );
   ALTER TABLE runs ADD COLUMN room_id INTEGER;`,
  // 15: 스킬(저장된 일하는 방법)과 봇별로 켠 스킬. 이름은 회원 안에서 대소문자를 무시하고 하나뿐이다.
  //     봇이나 스킬을 지우면 켠 기록도 함께 지워진다.
  `CREATE TABLE skills (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     description TEXT NOT NULL,
     body TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE UNIQUE INDEX skills_user_name ON skills(user_id, name COLLATE NOCASE);
   CREATE TABLE bot_skills (
     user_id INTEGER NOT NULL,
     bot_id TEXT NOT NULL,
     skill_id INTEGER NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
     PRIMARY KEY (user_id, bot_id, skill_id),
     FOREIGN KEY (user_id, bot_id) REFERENCES bots(user_id, id) ON DELETE CASCADE
   );
   CREATE INDEX bot_skills_skill ON bot_skills(skill_id);`,
  // 16: 작업자(회원의 컴퓨터)와 프로젝트(저장소). 작업자 토큰은 해시만 둔다. 이름은 회원 안에서 하나뿐이다.
  //     작업자나 프로젝트를 지우면 프로젝트에 붙인 작업자 기록도 함께 지워진다.
  `CREATE TABLE workers (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE,
     info TEXT,
     created_at INTEGER NOT NULL,
     last_seen_at INTEGER,
     connected_at INTEGER
   );
   CREATE UNIQUE INDEX workers_user_name ON workers(user_id, name COLLATE NOCASE);
   CREATE TABLE projects (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     repo TEXT NOT NULL,
     rules TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE UNIQUE INDEX projects_user_name ON projects(user_id, name COLLATE NOCASE);
   CREATE TABLE project_workers (
     project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     worker_id INTEGER NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
     PRIMARY KEY (project_id, worker_id)
   );
   CREATE INDEX project_workers_worker ON project_workers(worker_id);`,
  // 17: 루틴 트리거(schedule: 정해 둔 때, webhook: 바깥 서비스가 보낸 웹훅)와 웹훅 수신 기록.
  //     웹훅 루틴은 공개 id(hook_id)와 필터(JSON)를 가지고 schedule은 'null'이다. 서명 비밀은 비밀 보관함에 둔다.
  `ALTER TABLE routines ADD COLUMN trigger_kind TEXT NOT NULL DEFAULT 'schedule';
   ALTER TABLE routines ADD COLUMN hook_id TEXT;
   ALTER TABLE routines ADD COLUMN hook_filter TEXT;
   CREATE UNIQUE INDEX routines_hook ON routines(hook_id);
   CREATE TABLE webhook_deliveries (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     routine_id INTEGER NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
     delivery_id TEXT,
     event TEXT,
     result TEXT NOT NULL CHECK (result IN ('run', 'ignored', 'duplicate', 'limited', 'skipped', 'rejected')),
     note TEXT,
     received_at INTEGER NOT NULL
   );
   CREATE INDEX webhook_deliveries_routine ON webhook_deliveries(routine_id, id);
   CREATE INDEX webhook_deliveries_delivery ON webhook_deliveries(routine_id, delivery_id);`,
  // 18: 개발 작업(봇이 프로젝트의 작업자에게 맡긴 일)과 작업자별 시도 기록. 대기(queued)에 worker_id가 있으면 받기를 기다리는 중이다.
  //     프로젝트를 지우면 작업도 지워지고, 작업자를 지우면 맡은 작업의 worker_id가 비어 다른 작업자가 이어받는다.
  `CREATE TABLE jobs (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     bot_id TEXT NOT NULL,
     title TEXT NOT NULL,
     instruction TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
     branch TEXT NOT NULL,
     worker_id INTEGER REFERENCES workers(id) ON DELETE SET NULL,
     offered_at INTEGER,
     accepted_at INTEGER,
     takeovers INTEGER NOT NULL DEFAULT 0,
     progress_at INTEGER,
     note TEXT,
     sha TEXT,
     summary TEXT,
     pr_url TEXT,
     error TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX jobs_user ON jobs(user_id, id);
   CREATE INDEX jobs_status ON jobs(status, id);
   CREATE TABLE job_attempts (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
     worker_id INTEGER REFERENCES workers(id) ON DELETE SET NULL,
     offered_at INTEGER NOT NULL,
     accepted_at INTEGER,
     ended_at INTEGER,
     end_reason TEXT
   );
   CREATE INDEX job_attempts_job ON job_attempts(job_id, id);`,
  // 19: 로그인(OAuth)으로 붙인 연결의 인가 서버 정보·상태·만료 시각(JSON, 비밀 없음). 토큰은 보관함에 둔다.
  `ALTER TABLE connections ADD COLUMN oauth_json TEXT;`,
  // 20: 봇 브라우저 로그인. 사용자에게 받는 로그인·인증 코드 요청(값은 두지 않는다)과
  //     회원·봇·사이트(origin)별 로그인 상태(저장 방식, 연속 실패 횟수). 저장한 아이디·비밀번호는 secrets에 봉인한다.
  `CREATE TABLE login_requests (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     run_id INTEGER,
     bot_id TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('login', 'code')),
     origin TEXT NOT NULL,
     title TEXT NOT NULL,
     fields TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('pending', 'answered', 'succeeded', 'failed', 'denied', 'expired')),
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     decided_at INTEGER
   );
   CREATE INDEX login_requests_user ON login_requests(user_id, status, id);
   CREATE TABLE saved_logins (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     bot_id TEXT NOT NULL,
     origin TEXT NOT NULL,
     save TEXT NOT NULL CHECK (save IN ('none', 'session', 'password')),
     failures INTEGER NOT NULL DEFAULT 0,
     last_used_at INTEGER,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     UNIQUE (user_id, bot_id, origin)
   );`,
  // 21: 먼저 말 걸기 하루 횟수 상한을 없앤다(비서가 새 소식을 보고 필요할 때만 말한다).
  //     예전 상한 값(0 포함)은 옮기지 않는다. 사용자 결정으로 횟수 상한은 어떤 형태로도 남기지 않는다.
  //     check 루틴이 마지막으로 새 소식을 살펴본 때(판단을 마친 소식의 끝, 밀리초). 아직 살펴본 적이 없으면 NULL이다.
  //     루틴 실행 기록이 끝난 때. 오래 돈 실행의 실패를 끝난 때로 새 소식에 넣는다.
  `ALTER TABLE user_settings DROP COLUMN daily_proactive_max;
   ALTER TABLE routines ADD COLUMN seen_at INTEGER;
   ALTER TABLE routine_runs ADD COLUMN ended_at INTEGER;`,
  // 22: 묻기 카드. 봇이 버튼 2~3개 달린 질문을 보내고, 사용자가 고른 버튼 번호(answer)를 남긴다. 하루가 지나면 만료된다.
  `CREATE TABLE asks (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     bot_id TEXT NOT NULL,
     question TEXT NOT NULL,
     options TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('pending', 'answered', 'expired')),
     answer INTEGER,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     answered_at INTEGER
   );
   CREATE INDEX asks_user_status ON asks(user_id, status, id);`,
  // 23: check 루틴이 먼저 알린 기록(판단 메모). 같은 제안을 되풀이하지 않도록 다음 판단에 지난 기록으로 넣는다. 90일 뒤 지운다.
  `CREATE TABLE check_notes (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     routine_id INTEGER NOT NULL,
     bot_id TEXT NOT NULL,
     about TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE INDEX check_notes_bot ON check_notes(user_id, bot_id, created_at);`,
  // 24: 바깥 소식을 읽지 못한 연결·서비스별로 다시 읽을 시작 시각만 둔다. 성공한 쪽은 seen_at을 따른다.
  `ALTER TABLE routines ADD COLUMN outside_retry TEXT;`,
];

export type Db = DatabaseSync;

/** dataDir 아래 agent.db를 연다. ':memory:'를 주면 테스트용 메모리 DB를 쓴다. */
export function openDb(dataDir: string | ':memory:', migrations: readonly string[] = MIGRATIONS): Db {
  let file = ':memory:';
  if (dataDir !== ':memory:') {
    fs.mkdirSync(dataDir, { recursive: true });
    file = path.join(dataDir, 'agent.db');
  }
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    migrate(db, migrations);
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

export function schemaVersion(db: Db): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  return row.user_version;
}

function migrate(db: Db, migrations: readonly string[]): void {
  const current = schemaVersion(db);
  if (current > migrations.length) {
    throw new Error(`DB 스키마(${current})가 이 서버가 아는 버전(${migrations.length})보다 새로워요.`);
  }
  for (let i = current; i < migrations.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(migrations[i]);
      db.exec(`PRAGMA user_version = ${i + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}
