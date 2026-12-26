export const REMOTE_IMAGES_STORAGE_KEY = "rakazo.loadRemoteImages";
export type RemoteImagesPreference = "on" | "off";

/**
 * 고르지 않았으면 끈다. 그림의 주소는 봇이 적고, 여는 순간 그 주소가 바깥으로 나간다. 바깥 글에 속은 봇이
 * 주소에 메일이나 일정을 실을 수 있어서, 직접 켜거나 그림을 눌렀을 때만 연다.
 */
export function normalizeRemoteImagesPreference(
  raw: string | null | undefined,
): RemoteImagesPreference {
  return raw?.trim().toLowerCase() === "on" ? "on" : "off";
}
