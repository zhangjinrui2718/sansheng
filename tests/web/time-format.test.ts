/**
 * 屏上的时刻格式(2026-12-08,企业级打磨 P7)
 *
 * **月/日 时:分,24 小时制,不随系统语言变。** 此前 `fmtTime` 交给
 * `toLocaleString(undefined, …)`:系统语言是英文时,同一个时刻显示成
 * 「07/01, 06:00 AM」—— 成员面板里「他说了什么」是 12 小时制、同一屏的身份条是
 * 系统另一种写法,两处对不上。时刻是给人对照的,写法只能有一种。
 *
 * 全站的时间戳都走这两个函数(`entity-inspector.test.ts` 另有一条:抽屉里不许自己调 `fmtTime`)。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fmtTime, fmtTimeFull } from "../../web/src/lib/vocab";

describe("时刻:月/日 时:分,24 小时制", () => {
  it("同一个时刻在哪种系统语言下都是同一种写法", () => {
    expect(fmtTime(new Date(2026, 9, 7, 17, 14).getTime())).toBe("10/07 17:14");
    // 上午六点:没有 AM / PM,也不是「6:00」—— 两位
    expect(fmtTime(new Date(2026, 6, 1, 6, 0).getTime())).toBe("07/01 06:00");
    expect(fmtTime(new Date(2026, 11, 31, 23, 5).getTime())).toBe("12/31 23:05");
  });

  it("完整时刻带年份与秒(身份条的悬停用它)", () => {
    expect(fmtTimeFull(new Date(2026, 6, 1, 6, 0, 9).getTime())).toBe("2026-07-01 06:00:09");
  });

  it("不是合法时间 ⇒ 「—」(不显示 NaN/NaN,也不编一个时刻)", () => {
    expect(fmtTime(Number.NaN)).toBe("—");
    expect(fmtTimeFull(Number.NaN)).toBe("—");
  });

  it("两个函数都不问系统语言 —— 值的断言只在英文系统的机器上才抓得到回退,这一条在哪种机器上都抓得到", () => {
    const src = readFileSync(join(process.cwd(), "web/src/lib/vocab.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const body = (name: string): string => {
      const at = src.indexOf(`export function ${name}(`);
      expect(at, `${name} 不在了`).toBeGreaterThanOrEqual(0);
      return src.slice(at, src.indexOf("\n}\n", at));
    };
    expect(body("fmtTime")).not.toMatch(/toLocale/);
    expect(body("fmtTimeFull")).not.toMatch(/toLocale/);
  });
});
