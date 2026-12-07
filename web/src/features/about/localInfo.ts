/**
 * 关于页「本机信息」那一段(2026-12-07,企业级打磨 P3)—— 判据是纯函数,取数是一个 hook。
 *
 * 版本 / 模型 / 数据目录 / 工作目录:出了事要报给别人的四样东西,此前界面上没有一处能一次看全
 * (模型在顶栏、工作目录在设置页、数据目录哪儿都没有)。读的是 `GET /api/health` ——
 * **不加新端点**,也不另存一份:它回的是此刻生效的设置(P2)。
 *
 * 读不到就照 P2 的规矩说读不到(红字 + 重试),不许渲染成「未知」或空着。
 *
 * ⚠️ 状态用全站唯一的那个判别联合(`RemoteState`),不另写一套「加载 / 出错 / 拿到了」——
 * 「四态的判据只有一处」(`tests/web/data-state.test.ts` 的 ratchet,这一份第一版就撞上了它)。
 */
import { useEffect, useState } from "react";
import type { HealthResponse } from "@shared/types/platform";
import { remoteOf, type RemoteState } from "@/components/ui/DataState";
import { getHealth } from "@/lib/api";

export interface LocalInfoRow {
  readonly label: string;
  readonly value: string;
}

export type LocalInfoState = RemoteState<readonly LocalInfoRow[]>;

/** 四行的顺序固定(版本 → 模型 → 数据目录 → 工作目录);没接上模型时那一行如实写「还没接上」。 */
function localInfoRows(health: HealthResponse): readonly LocalInfoRow[] {
  const model = health.modelId === null ? "还没接上" : health.provider === null ? health.modelId : `${health.modelId}(${health.provider})`;
  return [
    { label: "版本", value: health.version },
    { label: "模型", value: model },
    { label: "数据目录", value: health.dataDir },
    { label: "工作目录", value: health.cwd },
  ];
}

/** 还没取回 = 加载中;取失败 = 出错(原文留着);取回了 = 就绪。不判「查完了读不到」—— 那一条路是出错。 */
export function localInfoOf(health: HealthResponse | null, error: string | null): LocalInfoState {
  return remoteOf(health === null ? null : localInfoRows(health), error, true);
}

/** 取一次;`retry` 清掉手里的那一份再取(读失败之后的那条路)。 */
export function useLocalInfo(): readonly [LocalInfoState, () => void] {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    getHealth()
      .then((h) => {
        if (!alive) return;
        setHealth(h);
        setError(null);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [attempt]);
  const retry = (): void => {
    setHealth(null);
    setError(null);
    setAttempt((n) => n + 1);
  };
  return [localInfoOf(health, error), retry] as const;
}
