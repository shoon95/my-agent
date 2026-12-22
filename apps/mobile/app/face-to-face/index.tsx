import { useLocalSearchParams } from "expo-router";
import { FaceToFace } from "../../components/meetings/face-to-face";
import { useRecordingAccount } from "../../lib/meetings/recording-device";
import { rpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";

export default function FaceToFaceScreen() {
  const account = useRecordingAccount();
  const { botId = "" } = useLocalSearchParams<{ botId?: string }>();
  const bot = useScreenQuery(rpcQuery("bots/get", { botId }), { enabled: Boolean(botId) }).data;
  if (account === null) return null;
  // Another account starts over, with nothing of what was said before.
  return <FaceToFace key={account} spaceId={bot?.spaceId} />;
}
