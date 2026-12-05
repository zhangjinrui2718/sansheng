/**
 * 「项目」这一页该显示**哪一屏** —— 纯函数(2026-12-05,领域模型重构批 1)。
 *
 * 三种屏,不许混(「读不到 ≠ 没有」):
 *   · 地址没点名项目 ⇒ **列表**;
 *   · 点名的项目**服务端明说不存在** ⇒ 「找不到这个项目」+ 出路(回列表);
 *   · 其余 ⇒ **详情**(详情还在路上 / 别的读失败,都由详情自己那几块如实说)。
 *
 * ⚠️ **「不存在」只听项目自己那一次读的**(`useProjectDetail().notFound`,
 * 服务端 `not_found`)。此前这里靠「项目列表到齐了、而它不在里面」来判 —— 那条路
 * 分不开「列表还没回来」与「真的没有」:首帧列表是空的,不特殊处理就会闪一下
 * 「找不到这个项目」;而列表读失败时永远判不出来。项目详情端点对不存在的项目
 * 本来就明说 `not_found`,那是更直接的一份事实。
 *
 * 本文件不 import React —— 单测直接比结果,不必渲染组件。
 */
export type ProjectScreen = "list" | "missing" | "detail";

export function projectScreenOf(input: {
  /** 地址里的 `project=`(`null` / 空串 = 没点名)。 */
  projectId: string | null;
  /** 项目自己那一次读是否明说了「不存在」。 */
  notFound: boolean;
}): ProjectScreen {
  if (input.projectId === null || input.projectId === "") return "list";
  if (input.notFound) return "missing";
  return "detail";
}

/** store 里错误的原样(列表只取判据要用的两格;`null` = 没有错误)。 */
export type ListError = { code: string; message: string } | null;

/**
 * 这个错误算不算「**项目列表自己**加载失败」—— 算就返回要显示的那句话,不算返回 `null`。
 *
 * ⚠️ 只有 code 以 `_load_failed` 结尾的才算:别的错误(「他正忙着,你那条没发出去」)
 * 各有各的落点 —— 把它说成「项目列表加载失败」是一句假话:列表没有失败,
 * 失败的是另一件事(与左栏 `HistoryRail` 同一条判据)。
 */
export function listErrorOf(error: ListError): string | null {
  return error !== null && error.code.endsWith("_load_failed") ? error.message : null;
}
