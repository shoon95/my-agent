import React, { useState, useEffect } from "react";
import { Check, ChevronLeft, LockKeyhole } from "lucide-react";
import { Button as B } from "../../packages/ui-web/src/components/ui/button";
import { UI_APPEARANCE_STORAGE_KEY } from "../../packages/ui-tokens/src/index";
import {
  loginIssue,
  validateLogin,
  type LoginInfo,
} from "../../packages/core/src/account/personal-login";

export function LoginSettings() {
  const [info, setInfo] = useState<LoginInfo>(),
    [error, warn] = useState(""),
    [pending, wait] = useState(false),
    [done, saved] = useState(false);
  useEffect(() => {
    document.documentElement.dataset.theme =
      localStorage.getItem(UI_APPEARANCE_STORAGE_KEY) ??
      (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    document.title = "로그인 설정";
    const controller = new AbortController();
    fetch("./login-settings", {
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const data = await r.json();
        if (!data.email) throw Error();
        setInfo(data);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          warn("관리자로 로그인한 뒤 다시 열어 주세요.");
      });
    return () => controller.abort();
  }, []);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!info || pending) return;
    const form = e.currentTarget,
      data = new FormData(form);
    const email = String(data.get("email") || "").trim(),
      password = String(data.get("newPassword") || "");
    const issue = validateLogin(
      email,
      password,
      String(data.get("confirm") || ""),
    );
    if (issue) {
      warn(loginIssue(issue));
      return;
    }
    wait(true);
    warn("");
    try {
      const r = await fetch("./login-settings", {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Personal": "1" },
        body: JSON.stringify({
          email,
          password,
          current: String(data.get("current") || ""),
        }),
      });
      const value = await r.json();
      if (!r.ok || value.ok !== true) {
        if (value.error === "current" && info.trusted)
          setInfo({ ...info, trusted: false });
        warn(loginIssue(value.error));
        return;
      }
      form.reset();
      setInfo(value);
      saved(true);
    } catch {
      warn(loginIssue());
    } finally {
      wait(false);
    }
  }
  const first = info?.email?.endsWith("@rakazo.test");
  return (
    <div className="login-shell">
      <section className="login-panel" aria-labelledby="settings-title">
        <a href="./" className="login-back">
          <ChevronLeft />
          회의 비서
        </a>
        <div className="login-title">
          {done ? <Check /> : <LockKeyhole />}
          <h1 id="settings-title">
            {done ? "로그인 정보를 저장했어요" : "이메일 및 비밀번호"}
          </h1>
        </div>
        {done ? (
          <>
            <p>
              <b>{info?.email}</b>로 로그인하세요. 다른 기기에서는
              로그아웃됐어요. Mac이 연결되면 키체인에 자동으로 저장돼요.
            </p>
            <B className="primary" onClick={() => location.assign("/")}>
              비서 열기
            </B>
          </>
        ) : info ? (
          <form onSubmit={submit}>
            <p>기존 계정의 봇과 대화는 그대로 유지돼요.</p>
            <fieldset disabled={pending}>
              <label>
                로그인 이메일
                <input
                  name="email"
                  type="email"
                  autoComplete="username"
                  placeholder="name@example.com"
                  defaultValue={first ? "" : info.email}
                  autoCapitalize="none"
                  maxLength={254}
                  required
                />
              </label>
              {!info.trusted && (
                <label>
                  현재 비밀번호
                  <input
                    type="password"
                    name="current"
                    autoComplete="current-password"
                    required
                    maxLength={128}
                  />
                </label>
              )}
              {!info.trusted && first && (
                <small>
                  현재 비밀번호를 모르면 Mac에서 ‘로그인 설정.command’를 열어
                  주세요.
                </small>
              )}
              <label>
                새 비밀번호
                <input
                  name="newPassword"
                  type="password"
                  placeholder="8자 이상"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  required
                />
              </label>
              <label>
                새 비밀번호 확인
                <input
                  name="confirm"
                  type="password"
                  autoComplete="new-password"
                  maxLength={128}
                  required
                />
              </label>
            </fieldset>
            <small className="login-note">
              저장하면 다른 기기에서 로그아웃돼요. Mac이 연결되면 키체인도
              갱신돼요.
            </small>
            <B type="submit" className="primary" disabled={pending}>
              {pending ? "저장 중…" : "로그인 정보 저장"}
            </B>
          </form>
        ) : !error ? (
          <p>로그인 정보를 확인하고 있어요.</p>
        ) : null}
        {error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
      </section>
    </div>
  );
}
