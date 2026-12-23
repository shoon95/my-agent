import { LinkFaviconsContext, RemoteImagesContext } from "@rakazo/chat-ui/native";
import type { ReactNode } from "react";
import { useContext } from "react";

/**
 * 막으면 답에 든 사이트에 저절로 접속하지 않는다: 링크 아이콘을 부르지 않고, 웹 그림은 사람이
 * 누를 때만 부른다. 그림 주소에는 대화의 말이 실릴 수 있고, 받은 그림은 폰에 남는다.
 */
export function ThreadWebRequests({
  blocked,
  children,
}: {
  blocked: boolean;
  children: ReactNode;
}) {
  const favicons = useContext(LinkFaviconsContext);
  const images = useContext(RemoteImagesContext);
  return (
    <LinkFaviconsContext.Provider value={blocked ? null : favicons}>
      <RemoteImagesContext.Provider value={!blocked && images}>
        {children}
      </RemoteImagesContext.Provider>
    </LinkFaviconsContext.Provider>
  );
}
