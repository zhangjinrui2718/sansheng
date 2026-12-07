/**
 * 错误怎么上屏(2026-12-07,企业级打磨 P2)—— 判据 `entities/errorDisplay.ts`,壳 `features/chat/ErrorNotice.tsx`。
 *
 * ── 治的是什么病 ────────────────────────────────────────────────
 *
 * 对话页的错误块原来是「等宽字体的错误码 + 一整行 message」。供应商故障时那一行是:
 *
 *   provider_error
 *   供应商故障:供应商额度耗尽(HTTP 429) —— 未重试 —— 原文:{"type":"error","error":{…}} —— 已切到备用 provider … —— 已切到备用 provider,请重发一次
 *
 * 这一份钉:① 供应商故障拆成「一句话 / 平台做了什么 / 你该做什么 / 原文折叠」;② 别的错误码各有一句
 *    人话的抬头,没登记的用 message 的第一句 —— **不替服务端编原因**;③ 抬头说过的事不在下面再说一遍
 *    (静态预览里量到的:「已换到备用模型」连着出现两行);④ 原话与错误码只在折叠里;
 *    ⑤ `busy`(不是故障)走警示色;⑥ 消息列表接的是这一块。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { errorDisplayOf, type ErrorLike } from "@/entities/errorDisplay";
import { ErrorNotice } from "@/features/chat/ErrorNotice";

const ORIGIN = '{"type":"error","error":{"type":"rate_limit_error","message":"Rate limit reached for requests"}}';

const providerError = (over: Partial<NonNullable<ErrorLike["provider"]>> = {}): ErrorLike => ({
  code: "provider_error",
  message: `供应商故障:供应商限流(HTTP 429) —— 已自动重试 2 次 —— 原文:${ORIGIN} —— 已切到备用 provider a/m2 —— 已换到备用模型,把刚才那句再发一次就行`,
  provider: {
    kind: "rate_limit",
    status: 429,
    retries: 2,
    origin: ORIGIN,
    degradedTo: "a/m2",
    nextStep: "已换到备用模型,把刚才那句再发一次就行",
    ...over,
  },
});

describe("① 供应商故障:一句话 / 下一步 / 原文折叠", () => {
  it("有结构化说明 ⇒ 抬头是类别的一句话,行里只有「平台做了什么 + 你该做什么」,原话进细节", () => {
    const v = errorDisplayOf(providerError());
    expect(v.title).toBe("被供应商限流了");
    expect(v.facts).toEqual(["已自动重试 2 次", "备用模型 a/m2"]);
    expect(v.nextStep).toBe("已换到备用模型,把刚才那句再发一次就行");
    expect(v.detail).toContain("供应商原话:" + ORIGIN);
    expect(v.detail).toContain("错误码:provider_error");
    expect(v.detail).toContain("HTTP 429");
  });

  it("没重试、没降级 ⇒ 这两行不出现(不写「未重试」「没有备用」这种没有信息的行)", () => {
    const v = errorDisplayOf(providerError({ retries: 0, degradedTo: null, kind: "quota", status: undefined }));
    expect(v.title).toBe("这一家的额度用完了");
    expect(v.facts).toEqual([]);
    expect(v.nextStep).toBe("已换到备用模型,把刚才那句再发一次就行");
    expect(v.detail).not.toContain("HTTP");
  });

  it("每一类都有一句普通话的抬头(七类闭集,不许落空)", () => {
    const kinds = ["rate_limit", "quota", "auth", "network", "server", "context_overflow", "unknown"] as const;
    const titles = kinds.map((kind) => errorDisplayOf(providerError({ kind })).title);
    expect(new Set(titles).size, "两类说了同一句话").toBe(kinds.length);
    for (const t of titles) expect(t).toMatch(/[\u4e00-\u9fff]/);
  });

  it("旧服务端(没有结构化说明)⇒ 按旧的一整行拆:原话挪进细节,其余留在行里", () => {
    const v = errorDisplayOf({
      code: "provider_error",
      message: `供应商故障:网络故障 —— 未重试 —— 原文:Connection error. —— 可以稍后重试`,
    });
    expect(v.title).toBe("供应商出了问题");
    // 抬头已经说了是什么事:第一段与「未重试」不上屏;原话之后那段是「你该做什么」。
    expect(v.facts).toEqual([]);
    expect(v.nextStep).toBe("可以稍后重试");
    expect(v.detail).toBe("Connection error.");
  });
});

describe("② 别的错误码:一句人话的抬头,不编原因", () => {
  it("登记过的错误码各有抬头;message 原样留在行里", () => {
    const v = errorDisplayOf({ code: "unanswered_turn", message: "这一轮没有给出答复 —— 可以再说一次,或换个说法问" });
    expect(v.title).toBe("这一轮没有答复");
    expect(v.facts).toEqual([]); // 第一段「这一轮没有给出答复」与抬头是同一件事 —— 不重复
    expect(v.nextStep).toBe("可以再说一次,或换个说法问");
    expect(v.detail).toBe(null); // 抬头已经说清楚了 —— 不给一个只有错误码的折叠
    expect(errorDisplayOf({ code: "busy", message: "与你对话的那位正在跑" }).title).toBe("正在处理");
    // 「抬头 + 标点 + 新信息」⇒ 只留新信息(静态预览里量到过:「这一轮超时了」连着出现两行)。
    expect(errorDisplayOf({ code: "turn_timeout", message: "这一轮超时了,结果可能不完整" })).toEqual({
      title: "这一轮超时了",
      facts: ["结果可能不完整"],
      nextStep: null,
      detail: null,
    });
    // 抬头后面直接接字的是一个整句(「正在处理你上一句」)—— 不许切,原样留在行里。
    expect(errorDisplayOf({ code: "busy", message: "正在处理你上一句,这一句等下一轮" })).toEqual({
      title: "正在处理",
      facts: ["正在处理你上一句,这一句等下一轮"],
      nextStep: null,
      detail: null,
    });
  });

  it("没登记的错误码 ⇒ message 的第一句当抬头,全文留在行里,错误码进细节", () => {
    const v = errorDisplayOf({ code: "settings_write_failed", message: "设置没写进去:磁盘只读" });
    expect(v).toEqual({
      title: "设置没写进去",
      facts: ["设置没写进去:磁盘只读"],
      nextStep: null,
      detail: "错误码:settings_write_failed",
    });
    // 第一句太长(不是一句话)⇒ 截前 24 个字当抬头,原文仍在行里。
    const long = "x".repeat(40);
    expect(errorDisplayOf({ code: "weird", message: long }).title).toBe("x".repeat(24));
    expect(errorDisplayOf({ code: "weird", message: "" }).title).toBe("weird");
  });
});

describe("③④⑤ 屏幕上:不重复、原话只在折叠里;busy 走警示色", () => {
  it("供应商故障:抬头 / 平台做了什么(并成一行)/ 你该做什么;原话 JSON 与错误码只在「技术细节」里", () => {
    const html = renderToStaticMarkup(createElement(ErrorNotice, { error: providerError() }));
    expect(html).toContain("被供应商限流了");
    expect(html).toContain("已自动重试 2 次 · 备用模型 a/m2");
    expect(html).toContain("已换到备用模型,把刚才那句再发一次就行");
    // 同一件事不说两遍(第一版静态预览里「已换到备用模型」连着出现两行)。
    const visible = html.slice(0, html.indexOf("<details"));
    expect(visible.match(/备用模型/g)).toHaveLength(2); // 「备用模型 a/m2」+ 下一步那一句
    expect(visible.match(/已换到/g)).toHaveLength(1);
    expect(html).toContain('<details class="ss-disclosure">');
    expect(html).toContain("技术细节");
    // 只看**看得见的字**(去掉标签):容器上有 `data-code` 属性,那不是给人读的。
    const text = visible.replace(/<[^>]+>/g, "");
    expect(text, "原话 JSON 出现在折叠外面").not.toContain("rate_limit_error");
    expect(text, "错误码出现在折叠外面").not.toContain("provider_error");
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-code="provider_error"');
  });

  it("抬头说过的事不再重复;「你该做什么」单独一行、正文色", () => {
    const html = renderToStaticMarkup(
      createElement(ErrorNotice, { error: { code: "unanswered_turn", message: "这一轮没有给出答复 —— 可以再说一次,或换个说法问" } }),
    );
    const text = html.replace(/<[^>]+>/g, "");
    expect(text.match(/这一轮没有答复|这一轮没有给出答复/g)).toEqual(["这一轮没有答复"]);
    expect(text).toContain("可以再说一次,或换个说法问");
    expect(html).toMatch(/color:var\(--text-1\);margin-top:4px">可以再说一次,或换个说法问<\/div>/);
  });

  it("没有细节的错误不渲染折叠", () => {
    const html = renderToStaticMarkup(createElement(ErrorNotice, { error: { code: "busy", message: "正在处理" } }));
    expect(html).not.toContain("<details");
  });

  it("busy 不是故障:role=status、警示色,不用红色;也没有可折叠的细节", () => {
    const html = renderToStaticMarkup(createElement(ErrorNotice, { error: { code: "busy", message: "他正在跑" } }));
    expect(html).toContain('role="status"');
    expect(html).toContain("var(--warn-soft)");
    expect(html).not.toContain("var(--danger)");
  });

  it("文件系统读不到:第一行说清是什么情况,第二行是哪个文件夹、系统怎么说;不露 markdown 记号", () => {
    const src = readFileSync(join(process.cwd(), "web/src/features/projects/ProjectRecords.tsx"), "utf8");
    const m = /<Flag tone="cinnabar">\s*<div>读不到这个项目的文件夹[^<]*<\/div>\s*<div\s+className="font-mono"[^>]*>\s*\{workspace\.problem\}/.exec(src);
    expect(m, "读不到的那两行被改坏了 —— 第一行是界面的字,第二行才是服务端原话").not.toBeNull();
    // 旧的写法(一句里套三个引号,再接一段带 `**` 的服务端原话)不许回来。
    expect(src).not.toContain("这不是「空目录」,是「没读到」");
  });

  it("消息列表接的是 ErrorNotice;旧的「等宽错误码 + 一整行」不许回来", () => {
    const src = readFileSync(join(process.cwd(), "web/src/features/chat/MessageList.tsx"), "utf8");
    expect(src).toContain("<ErrorNotice error={error} />");
    expect(src).not.toContain('className="font-mono">{error.code}');
    expect(src).not.toContain("rgba(229, 72, 77");
  });
});
