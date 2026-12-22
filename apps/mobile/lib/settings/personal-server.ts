export function personalServer() {
  return (
    process.env.EXPO_PUBLIC_MOA === "1" &&
    !!process.env.EXPO_PUBLIC_API_URL &&
    (require("../api/api") as typeof import("../api/api")).currentApiBase().replace(/\/$/, "") ===
      process.env.EXPO_PUBLIC_API_URL.replace(/\/$/, "")
  );
}
