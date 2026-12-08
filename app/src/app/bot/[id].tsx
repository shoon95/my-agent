import { useLocalSearchParams } from 'expo-router';
import { ChatView } from '@/features/chat/ChatView';

export default function BotChat() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ChatView key={id} botId={id} />;
}
