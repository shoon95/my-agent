export type LoginInfo = {
  email?: string;
  trusted?: boolean;
  ok?: boolean;
  error?: string;
};

export function loginIssue(code?: string) {
  switch (code) {
    case "email":
      return "로그인에 쓸 이메일 주소를 확인해 주세요.";
    case "password":
      return "비밀번호는 8자에서 128자까지 사용할 수 있어요.";
    case "mismatch":
      return "새 비밀번호가 서로 달라요.";
    case "current":
      return "현재 비밀번호를 확인해 주세요. Mac에서 로그인 설정을 다시 열어도 돼요.";
    case "session":
      return "관리자 계정으로 다시 로그인해 주세요.";
    case "taken":
      return "이미 사용 중인 이메일이에요.";
    case "busy":
      return "이미 저장 중이에요. 잠시 기다려 주세요.";
    case "slow":
      return "시도 횟수를 초과했어요. 15분 후에 다시 시도해 주세요.";
    default:
      return "저장 여부를 확인할 수 없어요. 다시 열어 로그인 정보를 확인해 주세요.";
  }
}

export function validateLogin(email: string, password: string, confirmation: string) {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) || email.trim().length > 254) return "email";
  if (password.trim().length < 8 || password.length > 128 || password.includes("\0"))
    return "password";
  if (password !== confirmation) return "mismatch";
  return undefined;
}
