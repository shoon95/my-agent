import type { MenuComponentProps, MenuComponentRef } from "@expo/ui/community/menu";
import { MenuView } from "@expo/ui/community/menu";
import type { Ref } from "react";
import { useState } from "react";
import { View } from "react-native";

const fullWidth = { alignSelf: "stretch" } as const;

/**
 * 줄 전체를 감싸는 메뉴. 메뉴 부품은 안에 든 것만큼만 자리를 잡아서, 그냥 감싸면 줄이 글자 폭으로 줄고 오른쪽
 * 빈 곳은 눌리지 않는다. 부품 밖에서 폭을 재어 안의 줄에 준다.
 */
export function FullWidthMenu({
  children,
  ...props
}: Omit<MenuComponentProps, "style"> & { ref?: Ref<MenuComponentRef> }) {
  const [width, setWidth] = useState<number>();
  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={fullWidth}>
      <MenuView {...props} style={fullWidth}>
        <View style={[fullWidth, { width }]}>{children}</View>
      </MenuView>
    </View>
  );
}
