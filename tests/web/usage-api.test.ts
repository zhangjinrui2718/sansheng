/**
 * T4 · 前端**取数**层(`web/src/lib/api.ts` 的用量函数)
 *
 * ── 为什么只测 URL,不测数字 ────────────────────────────────────
 *
 * 这一层是**薄 fetch 封装**(文件头写着:任何页面/store 都不许再写 fetch)。
 * 它唯一的自造逻辑就是「路径 + 查询串怎么拼」—— 数字的权威值在后端
 * (`tests/platform/usage-http.test.ts` 守),渲染在 T5。
 * 所以这里只钉三件事:
 *
 *   ① `days` / `limit` **透传**了没(`undefined` 一律不发,让后端用它自己的默认值
 *      —— 前端替后端选窗口 = 两处会漂的真相);
 *   ② 项目用量走的是 `/projects/:id/usage`,**不是**「项目 id 传空串」;
 *   ③ 非 2xx 仍然抛带 `code` 的 `ApiError`(与全仓其余端点同一条错误语义)。
 *
 * ── 2026-12-06(领域模型重构批 4):哪几条退役、为什么 ────────────
 * 「没挂项目的对话走 `/api/intake/usage`(不是 projects/空;那条读面当年叫「接待会话」)」这一条**退役**:
 * 「接待会话」已被「没挂项目的对话」取代,而**没挂项目的对话的用量现在没有读面**
 * (`getIntakeUsage` 已随 `/api/intake/*` 端点一起删除;已知缺口,如实记,不补)。
 * ② 由此改成只钉「项目用量有自己的端点、id 要编码」;`getProjectUsage` 本身没动。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, getProjectUsage } from "../../web/src/lib/api.js";
import { fmtTokens } from "../../web/src/lib/vocab.js";

interface Seen {
  url: string;
}

/** 桩掉 fetch:返回一个合法的空用量视图,并把请求 URL 记下来。 */
function stubApi(routes: Record<string, unknown> = {}): Seen[] {
  const seen: Seen[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    seen.push({ url: String(url) });
    const path = String(url).replace("/api", "");
    if (!(path in routes)) {
      return { ok: false, status: 404, statusText: "Not Found", text: async () => "{}" };
    }
    return { ok: true, status: 200, statusText: "OK", text: async () => JSON.stringify(routes[path]) };
  });
  return seen;
}

const EMPTY_USAGE = {
  usage: {
    projectId: "p-1", window: { days: 7, since: 0, until: 1 },
    totals: { input: 0, output: 0, cacheRead: 0, turns: 0 },
    allTime: { input: 0, output: 0, cacheRead: 0, turns: 0 },
    today: { input: 0, output: 0, cacheRead: 0, turns: 0 },
    byAgent: [], byWork: [], byDay: [], byDayTruncated: false, updatedAt: null,
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("用量取数 · 路径与查询串", () => {
  it("项目用量走 `/api/projects/:id/usage`,projectId 要 URL 编码(不是「项目 id 传空串」)", async () => {
    const seen = stubApi({ "/projects/p%2F1/usage": EMPTY_USAGE });
    await getProjectUsage("p/1");
    expect(seen.map((s) => s.url)).toEqual(["/api/projects/p%2F1/usage"]);
    // 「项目用量」与「没挂项目的对话」没有共享一条端点 —— 后者根本没有用量读面(见文件头)。
    expect(seen.every((s) => s.url.includes("/projects/"))).toBe(true);
  });

  it("★ 不传 days / limit ⇒ **一个查询参数都不发**(让后端用它自己的默认值)", async () => {
    const seen = stubApi({ "/projects/p-1/usage": EMPTY_USAGE });
    await getProjectUsage("p-1");
    expect(seen[0]!.url).toBe("/api/projects/p-1/usage");
    expect(seen[0]!.url).not.toContain("?");
  });

  it("传了就透传(今日 = days=1;最近 7 天 = days=7)", async () => {
    const seen = stubApi({ "/projects/p-1/usage?days=1": EMPTY_USAGE, "/projects/p-1/usage?days=7&limit=3": EMPTY_USAGE });
    await getProjectUsage("p-1", { days: 1 });
    await getProjectUsage("p-1", { days: 7, limit: 3 });
    expect(seen.map((s) => s.url)).toEqual([
      "/api/projects/p-1/usage?days=1",
      "/api/projects/p-1/usage?days=7&limit=3",
    ]);
  });

  it("契约字段原样带回来(`cacheRead` 在;**没有 `cost`**)", async () => {
    stubApi({
      "/projects/p-1/usage": {
        usage: {
          ...EMPTY_USAGE.usage,
          totals: { input: 10398, output: 173, cacheRead: 10240, turns: 2 },
        },
      },
    });
    const r = await getProjectUsage("p-1");
    expect(r.usage.totals).toEqual({ input: 10398, output: 173, cacheRead: 10240, turns: 2 });
    expect(Object.keys(r.usage.totals)).not.toContain("cost");
    expect(JSON.stringify(r)).not.toContain("cost");
  });
});

describe("用量取数 · 错误语义与其余端点一致", () => {
  it("后端 404 ⇒ 抛 `ApiError`,code 取自 body", async () => {
    vi.stubGlobal("fetch", async () => ({
      ok: false,
      status: 404,
      statusText: "Not Found",
      text: async () => JSON.stringify({ error: { code: "not_found", message: "项目不存在" } }),
    }));
    const err = await getProjectUsage("p-1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("not_found");
    expect((err as ApiError).status).toBe(404);
  });
});

// ════════════════════════════════════════════════════════════════
// token 的**紧凑读法**(2026-10-08 成本观测面)
// ════════════════════════════════════════════════════════════════

describe("`fmtTokens`:给人扫一眼的近似值,而不是精确数", () => {
  it("小于 1000 原样返回(近似一个三位数只会丢信息)", () => {
    expect(fmtTokens(0)).toBe("0");
    expect(fmtTokens(7)).toBe("7");
    expect(fmtTokens(999)).toBe("999");
  });

  it("k / M 两档:每一档都进位正确", () => {
    expect(fmtTokens(1000)).toBe("1.0k");
    expect(fmtTokens(9_400)).toBe("9.4k");
    expect(fmtTokens(10_000)).toBe("10k");
    expect(fmtTokens(1_294_099)).toBe("1.29M");
    expect(fmtTokens(1_000_000)).toBe("1.00M");
  });

  it("**负样本**:NaN / 负数 / Infinity ⇒ `—`,**不许**回一个 0", () => {
    // 编一个 0 会让「读不到」看起来像「没花钱」—— 与 `runtime: "unavailable"`
    // 不许渲染成「空闲」是同一条纪律。
    for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(fmtTokens(bad), `${bad} 必须是「读不到」`).toBe("—");
    }
  });
});
