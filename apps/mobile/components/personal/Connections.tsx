import { ScrollView } from "react-native";
import { Service, ServiceList } from "./connection-list";
import { connectionService } from "./connection-services";

export const connectionTitle = (service?: string) => connectionService(service)?.title ?? "연결";

/** 내 비서가 쓸 수 있는 서비스. `service`가 있으면 그 서비스 하나를 보여 준다. */
export function Connections({ service }: { service?: string }) {
  const found = connectionService(service);
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ padding: 16, paddingBottom: 32, gap: 20 }}
    >
      {found ? <Service id={found.id} asks={found.asks} /> : <ServiceList />}
    </ScrollView>
  );
}
