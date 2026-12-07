/**
 * 左栏列表的读面(2026-12-08,企业级打磨 P5)—— 对话历史与项目列表共用的一套说法。
 *
 * 左栏的列表与页面中间的读面有一处不同:**刷新失败时,手上那一份(上一次取回的)要照常显示** ——
 * 列表是导航,不该因为一次刷新失败就从屏上消失。所以这里不用一个 `<DataState>` 包住整栏
 * (那会在读失败时把旧行一起藏掉),而是:
 *
 *   · 还没查过(第一次读没落定、手上是空的)⇒ **什么都不说** —— 不说「加载中」,更不说「还没有」;
 *   · 还在读、手上是空的 ⇒ 一行小字(底座说);
 *   · 读失败、手上有上一次那一份 ⇒ 那一份照常显示,顶上说一句(红壳与「重试」仍由底座给,这里不手写);
 *   · 读失败、手上是空的 ⇒ 只说读不到(一次读失败不许被说成「你还没有…」);
 *   · 查过了、确实是空的 ⇒ 调用点的那句空态。
 *
 * ⚠️ 红壳与「重试」入口只有一处(`ui/DataState.tsx`);这里只是把「旧行留着」那一种情形摆对,
 * 不另造第四态链。
 */
import type { ReactNode } from "react";
import { DataState, remoteListOf } from "@/components/ui/DataState";

export function RailReadState<T>(props: {
  /** 这份列表叫什么(「对话列表」「项目列表」)—— 读不到时那句的前缀。 */
  what: string;
  rows: readonly T[];
  loading: boolean;
  /** 第一次读落定没有(成功或失败都算)。没查过 ⇒ 什么都不说。 */
  asked: boolean;
  /** 这一次读失败的原因(`null` = 没在读失败)。 */
  error: string | null;
  /** 真的没有(查过了、是空的)时说什么。 */
  empty: ReactNode;
  /** 读失败那一块挂在哪个标记上(走查与测试按它找)。 */
  errorRole: string;
  onRetry(): void;
  children: (rows: readonly T[]) => ReactNode;
}): ReactNode | null {
  if (!props.asked && props.rows.length === 0 && props.error === null) return null;
  const stale = props.error !== null && props.rows.length > 0;
  return (
    <>
      {stale && (
        <div data-role={props.errorRole}>
          <DataState
            what={props.what}
            state={remoteListOf([], false, props.error)}
            variant="inline"
            errorLabel={`${props.what}读不到`}
            onRetry={props.onRetry}
          >
            {() => null}
          </DataState>
        </div>
      )}
      <div data-role={props.error !== null && !stale ? props.errorRole : undefined}>
        <DataState
          what={props.what}
          state={remoteListOf(props.rows, stale ? false : props.loading, stale ? null : props.error)}
          variant="inline"
          errorLabel={`${props.what}读不到`}
          loadingLabel="加载中…"
          onRetry={props.onRetry}
        >
          {() => (props.rows.length === 0 ? props.empty : props.children(props.rows))}
        </DataState>
      </div>
    </>
  );
}
