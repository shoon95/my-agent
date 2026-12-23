import { meetingDestination } from "@rakazo/core";
import { useLocalSearchParams } from "expo-router";
import { FaceToFace } from "../../components/meetings/face-to-face";
import { useRecordingAccount } from "../../lib/meetings/recording-device";
import { rpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";

export default function FaceToFaceScreen() {
  const account = useRecordingAccount();
  const { botId = "", threadId } = useLocalSearchParams<{ botId?: string; threadId?: string }>();
  const enabled = account !== null && Boolean(botId);
  const bot = useScreenQuery(rpcQuery("bots/get", { botId }), { enabled }).data;
  if (account === null) return null;
  // Another account starts over, with nothing of what was said before.
  return <FaceToFace key={account} bot={bot && meetingDestination(bot, threadId)} />;
}
