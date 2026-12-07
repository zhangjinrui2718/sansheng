/**
 * 「一段时间」的普通话写法:`4 秒` / `10 秒` / `5 分钟` / `2 小时` / `3 天`
 * (2026-12-08,企业级打磨 P6)。
 *
 * 此前项目页写的是 `3600s` —— 面向开发者的记法,而这句话是给甲方读的
 * (「平台每 3600s 自动检查一次」)。**粒度只到它所在的那一档**,不说「1 小时 3 分钟」:
 * 这里回答的是「隔多久检查一次」「上次是多久之前」,多出来的精度没有信息。
 * 进位按四舍五入之后再看落在哪一档(3599 秒是「1 小时」,不是「60 分钟」)。
 */
export function durationLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} 秒`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} 分钟`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} 小时`;
  return `${Math.round(h / 24)} 天`;
}
