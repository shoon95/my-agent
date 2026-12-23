import { requireOptionalNativeModule } from "expo-modules-core";

type HomeWidget = {
  /** 위젯이 홈 화면에 놓여 있는지. */
  placed(): Promise<boolean>;
  /** 로그인한 동안 위젯을 켠다. `titles`가 거짓이면 일정의 제목과 시각을 가린다. */
  show(titles: boolean): Promise<void>;
  /** 확인할 일을 바꾼다. `clear`한 뒤에는 `show`할 때까지 아무 일도 하지 않는다. */
  setWork(work: string): Promise<void>;
  /** 저장한 것을 지운다. 다시 `show`할 때까지 일정도 보이지 않는다. */
  clear(): Promise<void>;
};

/** 안드로이드에만 있다. */
export const homeWidget = requireOptionalNativeModule<HomeWidget>("RakazoHomeWidget");
