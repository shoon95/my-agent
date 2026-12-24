import { describe, expect, it } from "vitest";
import { approvalAlert } from "./approval-alert.js";

describe("approvalAlert", () => {
  const alert = (locale: string | null, tool: string, action: string) => {
    const findUnique = async () => ({ locale });
    return approvalAlert({ user: { findUnique } } as never, "user", "Haru", tool, action);
  };

  it("names a built-in tool in Korean, and any other action as given", async () => {
    const title = "Haru 승인 요청";
    expect(await alert("ko-KR", "send_mac_message", "Send mac message")).toEqual({
      title,
      body: "메시지 보내기",
    });
    expect(await alert("ko", "generate_video", "Check video")).toEqual({
      title,
      body: "동영상 진행 확인",
    });
    expect(await alert("ko", "installed__demo__check_video", "Check video")).toEqual({
      title,
      body: "Check video",
    });
    expect(await alert("ko", "MULTI_EXECUTE", "Gmail send email")).toEqual({
      title,
      body: "Gmail send email",
    });
  });

  it("speaks English to everyone else, and when the language cannot be read", async () => {
    const english = { title: "Haru needs approval", body: "Generate image" };
    for (const locale of ["en-US", "ja", null])
      expect(await alert(locale, "generate_image", "Generate image")).toEqual(english);
    const findUnique = async () => {
      throw new Error("offline");
    };
    expect(
      await approvalAlert(
        { user: { findUnique } } as never,
        "user",
        "Haru",
        "generate_image",
        "Generate image",
      ),
    ).toEqual(english);
  });
});
