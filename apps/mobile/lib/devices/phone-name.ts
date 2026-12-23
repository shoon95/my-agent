import { Platform } from "react-native";

/** The model on Android; iOS only says which kind of device it is. */
export function phoneName(): string {
  if (Platform.OS === "ios") return Platform.isPad ? "iPad" : "iPhone";
  const model = (Platform.constants as { Model?: unknown }).Model;
  return (typeof model === "string" && model.trim() ? model.trim() : "Phone").slice(0, 128);
}
