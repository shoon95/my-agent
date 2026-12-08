import path from 'node:path';

export type Config = {
  /** 가입할 때 필요한 코드. 모르는 사람이 서버의 Claude를 쓰지 못하게 막는다. */
  signupCode: string;
  port: number;
  host: string;
  dataDir: string;
  /** 비서 대화 모델(별칭 또는 전체 id) */
  mainModel: string;
  /** 판단·기억 추출처럼 가벼운 일에 쓰는 모델 */
  lightModel: string;
  userName: string;
  timezone: string;
  /** 웹 앱처럼 브라우저에서 부를 때 허용할 출처. 비우면 브라우저 요청을 허용하지 않는다(폰 앱은 상관없다). */
  corsOrigins: string[];
  /** X-Forwarded-For를 믿을 프록시 주소(쉼표로 구분). 비우면 접속 주소를 그대로 쓴다. */
  trustedProxies: string[];
  /** 한 회원이 동시에 돌릴 수 있는 봇 대화 수 */
  maxConcurrentRuns: number;
  /** 한 회원의 루틴이 하루에 스스로 돌 수 있는 횟수(조용히 끝난 실행 포함). Claude 사용량을 지키는 안전선이다. */
  routineDailyRunLimit: number;
  /** Expo 푸시 보안 설정을 켰을 때 쓰는 접근 토큰. 없으면 토큰 없이 보낸다. */
  expoAccessToken?: string;
  /** 회원 한 명의 하루 사용 한도 기본값(USD 요금 환산). 없으면 한도가 없다. 관리자가 회원마다 바꿀 수 있다. */
  dailyLimitUsd?: number;
  /**
   * 관리자 회원 id. 관리자만 구성원의 하루 한도를 바꾼다.
   * 이메일이 아니라 id인 이유: 가입은 이메일 주인을 확인하지 않아, 가입 코드를 아는 사람이 관리자 이메일로 먼저 가입할 수 있다.
   * 관리자가 가입한 뒤 /v1/me의 user.id를 넣는다.
   */
  adminUserIds?: number[];
};

export class ConfigError extends Error {}

const MIN_TOKEN_LENGTH = 16;

/** 환경변수에서 설정을 읽는다. 필수 값이 없거나 잘못되면 ConfigError를 던져 서버가 뜨지 않게 한다. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const signupCode = env.SIGNUP_CODE ?? '';
  if (signupCode.length < MIN_TOKEN_LENGTH) {
    throw new ConfigError(
      `SIGNUP_CODE가 없거나 ${MIN_TOKEN_LENGTH}자보다 짧아요. .env에 넣어 주세요(예: openssl rand -hex 12).`,
    );
  }
  // 빈 값(PORT=)은 기본값으로 본다. Number('')는 0이라 그대로 두면 아무 포트에나 뜬다.
  const port = Number(env.PORT?.trim() || 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ConfigError(`PORT가 올바른 숫자가 아니에요: ${env.PORT}`);
  }
  const maxConcurrentRuns = Number(env.MAX_CONCURRENT_RUNS?.trim() || 3);
  if (!Number.isInteger(maxConcurrentRuns) || maxConcurrentRuns < 1 || maxConcurrentRuns > 20) {
    throw new ConfigError(`MAX_CONCURRENT_RUNS는 1~20 사이 정수여야 해요: ${env.MAX_CONCURRENT_RUNS}`);
  }
  const routineDailyRunLimit = Number(env.ROUTINE_DAILY_RUN_LIMIT?.trim() || 100);
  if (!Number.isInteger(routineDailyRunLimit) || routineDailyRunLimit < 1 || routineDailyRunLimit > 10_000) {
    throw new ConfigError(
      `ROUTINE_DAILY_RUN_LIMIT는 1~10000 사이 정수여야 해요: ${env.ROUTINE_DAILY_RUN_LIMIT}`,
    );
  }
  const dailyLimitUsd = env.DAILY_LIMIT_USD?.trim() ? Number(env.DAILY_LIMIT_USD.trim()) : undefined;
  if (dailyLimitUsd !== undefined && !(dailyLimitUsd >= 0 && dailyLimitUsd <= 10_000)) {
    throw new ConfigError(
      `DAILY_LIMIT_USD는 0~10000 사이 숫자예요(비우면 한도 없음): ${env.DAILY_LIMIT_USD}`,
    );
  }
  const adminUserIds = (env.ADMIN_USER_IDS ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
    .map((v) => {
      const id = Number(v);
      if (!/^\d+$/.test(v) || !Number.isSafeInteger(id) || id <= 0)
        throw new ConfigError(`ADMIN_USER_IDS는 쉼표로 나눈 회원 id(양의 정수)예요: ${v}`);
      return id;
    });
  return {
    signupCode,
    port,
    host: env.HOST || '127.0.0.1',
    dataDir: path.resolve(env.DATA_DIR || './data'),
    mainModel: env.MAIN_MODEL || 'sonnet',
    lightModel: env.LIGHT_MODEL || 'haiku',
    userName: env.USER_NAME || '사용자',
    timezone: env.TZ_NAME || 'Asia/Seoul',
    corsOrigins: (env.CORS_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    trustedProxies: (env.TRUSTED_PROXIES ?? '')
      .split(',')
      .map((a) => a.trim())
      .filter(Boolean),
    maxConcurrentRuns,
    routineDailyRunLimit,
    expoAccessToken: env.EXPO_ACCESS_TOKEN?.trim() || undefined,
    dailyLimitUsd,
    adminUserIds,
  };
}
