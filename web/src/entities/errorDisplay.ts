/**
 * 错误事件怎么上屏(2026-12-07,企业级打磨 P2)—— 纯判据,不 import React。
 *
 * ── 治的是什么病 ────────────────────────────────────────────────
 *
 * 此前对话页的错误块是「等宽字体的错误码 + 一整行 message」:
 *
 *   provider_error
 *   供应商故障:供应商额度耗尽(HTTP 429) —— 未重试 —— 原文:{"type":"error","error":{…}} —— 已切到备用 provider zai-coding-cn/glm-5.4 —— 已切到备用 provider,请重发一次
 *
 * 甲方要读三样他不需要的东西(错误码、JSON 原话、重复的一句)才找到唯一有用的那句。
 *
 * ── 现在 ────────────────────────────────────────────────────────
 *
 *   { title, facts, nextStep, detail }:`title` 一句话说是什么事;`facts` 是「平台已经做了什么」
 *   (上屏并成一行);`nextStep` 是「你该做什么」(单独一行);`detail` 是排查用的原话与错误码 ——
 *   默认折叠(点开才看)。抬头说过的事不在下面再说一遍。
 *
 * 供应商故障读服务端给的**结构化说明**(`ProviderErrorInfo`);没有它(别的错误码、旧服务端)时
 * 按错误码给一句人话的抬头,`message` 原样留在行里 —— **不替服务端编原因**。
 */
import type { ProviderErrorInfo } from "@shared/types/platform";

export interface ErrorLike {
  readonly code: string;
  readonly message: string;
  readonly provider?: ProviderErrorInfo;
}

export interface ErrorDisplay {
  /** 一句话:出了什么事。 */
  readonly title: string;
  /** 平台已经做了什么(一行一句,可以没有)。 */
  readonly facts: readonly string[];
  /** 你该做什么;服务端没说就是 `null`。 */
  readonly nextStep: string | null;
  /** 排查用的细节(供应商原话、错误码);没有就是 `null`。界面上默认折叠。 */
  readonly detail: string | null;
}

/** 供应商故障的类别 → 一句普通话(服务端的 `label` 是给日志看的工程说法)。 */
const PROVIDER_KIND_TITLE: Readonly<Record<ProviderErrorInfo["kind"], string>> = {
  rate_limit: "被供应商限流了",
  quota: "这一家的额度用完了",
  auth: "这一家的密钥不对",
  network: "连不上供应商",
  server: "供应商那边出了错",
  context_overflow: "这段对话太长了",
  unknown: "供应商出了问题",
};

/** 已知错误码 → 一句人话的抬头。没列的用 `message` 的第一句当抬头(不编原因)。 */
const CODE_TITLE: Readonly<Record<string, string>> = {
  busy: "正在处理",
  unanswered_turn: "这一轮没有答复",
  turn_timeout: "这一轮超时了",
  provider_error: "供应商出了问题",
  not_found: "找不到",
  queued_exhausted: "排队的几句没能带上",
};

/** 服务端的 `message` 用「 —— 」分段;空的段不算。 */
function clausesOf(message: string): string[] {
  return message.split(" —— ").map((p) => p.trim()).filter((p) => p !== "");
}

function providerDisplay(code: string, info: ProviderErrorInfo): ErrorDisplay {
  const title = PROVIDER_KIND_TITLE[info.kind] ?? PROVIDER_KIND_TITLE.unknown;
  const facts: string[] = [];
  // 没重试、没换家 ⇒ 这两行不出现(不写「未重试」「没有备用」这种没有信息的行)。
  if (info.retries > 0) facts.push(`已自动重试 ${info.retries} 次`);
  if (info.degradedTo !== null) facts.push(`备用模型 ${info.degradedTo}`);
  const detail = [
    `错误码:${code}`,
    `类别:${info.kind}${info.status !== undefined ? ` · HTTP ${info.status}` : ""}`,
    info.origin === "" ? null : `供应商原话:${info.origin}`,
  ]
    .filter((p): p is string => p !== null)
    .join("\n");
  return { title, facts, nextStep: info.nextStep === "" ? null : info.nextStep, detail };
}

/**
 * 没有结构化说明的旧式供应商故障消息(只有更早的服务端会发):
 * `供应商故障:… —— 重试情况 —— 原文:… —— 你该做什么`。抬头已经说了是什么事,
 * 第一段与「未重试」不再上屏;原话挪进细节。
 */
function legacyProviderMessage(message: string): ErrorDisplay {
  const parts = clausesOf(message);
  const originIdx = parts.findIndex((p) => p.startsWith("原文:"));
  const end = originIdx === -1 ? parts.length : originIdx;
  const facts = parts.slice(1, end).filter((p) => !p.startsWith("未重试"));
  const nextStep = originIdx === -1 ? null : parts.slice(originIdx + 1).join(" ") || null;
  const detail = originIdx === -1 ? null : parts[originIdx]!.slice(3);
  return { title: CODE_TITLE.provider_error!, facts, nextStep, detail };
}

export function errorDisplayOf(error: ErrorLike): ErrorDisplay {
  const { code, message } = error;
  if (code === "provider_error") {
    return error.provider !== undefined ? providerDisplay(code, error.provider) : legacyProviderMessage(message);
  }
  const known = CODE_TITLE[code];
  if (known === undefined) {
    // 没登记的错误码:`message` 的第一句(到第一个「:」为止,不超过 24 个字)当抬头,全文留在行里。
    const head = message.split(/[::]/)[0] ?? message;
    const title = head.length > 0 && head.length <= 24 ? head : (message.slice(0, 24) || code);
    return { title, facts: message === "" ? [] : [message], nextStep: null, detail: `错误码:${code}` };
  }
  // 登记过的错误码:抬头已经说了是什么事 —— 第一段不再重复;后面的段是「你该做什么」。
  // 只有一段 ⇒ 它是事实,留在行里;但「抬头 + 标点 + 新信息」(「这一轮超时了,结果可能不完整」)
  // 只留新信息。**标点才算**:抬头后面直接接字(「正在处理你上一句,…」)是一个整句,不许切。
  const [first, ...rest] = clausesOf(message);
  let fact = first;
  if (first !== undefined && first.startsWith(known)) {
    const tail = first.slice(known.length);
    if (/^[,,:：;；]/.test(tail)) fact = tail.replace(/^[,,:：;；\s]+/, "") || undefined;
  }
  const facts = rest.length > 0 || fact === undefined || fact === known ? [] : [fact];
  return { title: known, facts, nextStep: rest.length > 0 ? rest.join(" ") : null, detail: null };
}
