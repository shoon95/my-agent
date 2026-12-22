import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Button as B } from "../../packages/ui-web/src/components/ui/button";

export function Phone({ host }: { host: string }) {
  const [qr, setQr] = useState<
    { url: string; login: false } | { url: string; login: true; until: number }
  >();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!qr?.login) return;
    const id = setTimeout(
      () => {
        setQr(undefined);
        setError("시간이 지났어요. 새 QR을 만들어 주세요.");
      },
      Math.max(0, qr.until - Date.now()),
    );
    return () => clearTimeout(id);
  }, [qr]);
  async function issue(login: boolean) {
    if (busy) return;
    setQr(undefined);
    setError("");
    setBusy(true);
    try {
      const response = await fetch(
        login ? "/api/auth/phone-pairing/create" : "./installer",
        {
          method: "POST",
          redirect: "error",
          headers: { "x-personal": "1", "content-type": "application/json" },
          body: "{}",
        },
      );
      if (!response.ok) throw Error();
      const data = await response.json();
      if (login) {
        const until = Date.parse(data.expiresAt);
        if (!(until > Date.now())) throw Error();
        if (!/^[A-Za-z0-9_-]{32,128}$/.test(data.code)) throw Error();
        const params = new URLSearchParams({
          server: "https://" + host,
          code: data.code,
        });
        setQr({ login, url: "shoonagent://pair?" + params.toString(), until });
      } else {
        const link = new URL(data.url);
        if (
          link.origin !== "https://" + host ||
          link.username ||
          link.password ||
          link.search ||
          link.hash ||
          !/^\/install\/[a-f0-9-]{36}\/Agent\.apk$/.test(link.pathname)
        )
          throw Error();
        setQr({ login, url: link.href });
      }
    } catch {
      setError("QR을 만들 수 없어요. 로그인과 서버 연결을 확인해 주세요.");
    } finally {
      setBusy(false);
    }
  }
  if (qr)
    return (
      <section className="phone-code">
        <strong>
          {qr.login ? "2. 본인 계정 로그인" : "1. 안드로이드 앱 설치"}
        </strong>
        <QRCodeSVG
          value={qr.url}
          size={384}
          level="M"
          marginSize={5}
          bgColor="#ffffff"
          fgColor="#000000"
          title={qr.login ? "일회용 로그인" : "안드로이드 설치"}
        />
        <small>
          {qr.login
            ? new Date(qr.until).toLocaleTimeString("ko-KR") +
              "까지 · 한 번만 사용"
            : "ARM64 · 설치 링크 만료 없음"}
        </small>
        <p>
          {qr.login
            ? "내 휴대폰 카메라로만 스캔해 주세요. 주소가 " +
              host +
              "인지 확인하고 연결을 누르세요. 휴대폰 연결이 끝날 때까지 이 브라우저에서 로그아웃하지 마세요."
            : "휴대폰 카메라로 스캔해서 앱을 설치하세요. 이미 로그인했다면 업데이트 후 바로 열 수 있어요. 처음 사용한다면 아래에서 로그인 QR을 만드세요."}
        </p>
        {!qr.login ? (
          <B
            className="wide primary"
            disabled={busy}
            onClick={() => issue(true)}
          >
            2. 내 휴대폰 로그인 QR 만들기
          </B>
        ) : null}
        <B className="small" onClick={() => setQr(undefined)}>
          QR 숨기고 돌아가기
        </B>
      </section>
    );
  return (
    <section className="phone-link">
      <p>
        안드로이드 카메라로 설치 QR을 스캔해 앱을 설치한 뒤, 로그인 QR을 스캔해
        주세요.
      </p>
      <B className="wide outline" disabled={busy} onClick={() => issue(false)}>
        1. 설치 QR 만들기
      </B>
      <p className="hint">
        설치 링크에는 만료 기한이 없어요. 링크를 가진 사람은 앱을 받을 수
        있어요. 로그인 정보는 포함되지 않아요.
      </p>
      <B className="wide primary" disabled={busy} onClick={() => issue(true)}>
        2. 로그인 QR 만들기
      </B>
      <p>
        로그인 QR을 스캔하면 이 계정의 모든 대화와 관리자 권한을 사용할 수
        있어요. 본인 휴대폰에서만 사용하세요.
      </p>
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
