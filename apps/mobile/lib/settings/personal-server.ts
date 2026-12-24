import { personalEndpoint } from "./personal-endpoint";

export function personalServer() {
  return (
    process.env.EXPO_PUBLIC_MOA === "1" &&
    personalEndpoint((require("../api/api") as typeof import("../api/api")).currentApiBase())
  );
}
