import { LinkFaviconsContext, RemoteImagesContext } from "@rakazo/chat-ui/web";
import type { ReactNode } from "react";
import { createContext, useContext } from "react";

/** 임시 대화의 말인지. 말을 다른 곳에 남기거나 보내는 단추(페이지로 만들기, 읽어 주기)가 보고 숨는다. */
export const TemporaryChatContext = createContext(false);

/**
 * 곁가지를 감싼다. 임시 대화면 답에 든 그림과 링크 아이콘을 저절로 부르지 않는다. 주소에 말이 담겨
 * 바깥에 갈 수 있기 때문이다. 그림은 눌러서 볼 수 있다.
 */
export function SideChatPrivacy({
  temporary,
  children,
}: {
  temporary: boolean;
  children: ReactNode;
}) {
  const loadImages = useContext(RemoteImagesContext);
  const favicons = useContext(LinkFaviconsContext);
  return (
    <TemporaryChatContext.Provider value={temporary}>
      <RemoteImagesContext.Provider value={loadImages && !temporary}>
        <LinkFaviconsContext.Provider value={temporary ? null : favicons}>
          {children}
        </LinkFaviconsContext.Provider>
      </RemoteImagesContext.Provider>
    </TemporaryChatContext.Provider>
  );
}
