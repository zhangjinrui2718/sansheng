/**
 * 一次工具调用挂在哪个项目(领域模型重构批 5 · 2026-12-06)—— `runtime/callProject.ts` 三个纯函数。
 *
 * ── 换掉的那条规则 ──────────────────────────────────────────────
 *
 * 在此之前「工具 = 能力 × 作用域」里的作用域只有一个来源:**这条会话所在的那个项目**。
 * 业务经理管着很多项目,而甲方在没挂项目的对话里问「另一个项目怎么样了」时,它连
 * `project_read` 都调不了(任务正文却写着「要细节用 project_read」)。
 * 现在:面向甲方的角色,调用参数里的 `projectId` 优先,其次这条对话挂的项目。
 *
 * 三件事各一个纯函数,会话包装层(`agentRuntime/pi/session.ts`)只接线:
 *   ① `withCallProjectArg`   —— 交给 SDK 的工具定义长什么样(模型得看得见这个参数才会带);
 *   ② `resolveCallProject`   —— 这一次调用按哪个项目组装上下文、交给工具的参数是什么;
 *   ③ `callProjectHint`      —— 被拒之后告诉模型下一步。
 *
 * 端到端(过真的会话工厂 + 真的派发器 + 真的工具)在 `tests/platform/bm-cross-project.test.ts`。
 * 这一份只钉纯函数的判据 —— 每一条都能被一句改写变红,不依赖装配。
 */
import { describe, expect, it } from "vitest";
import { Type } from "@sinclair/typebox";
import {
  CALL_PROJECT_ARG, callProjectHint, declaresProjectId, resolveCallProject, withCallProjectArg,
} from "../../src/platform/runtime/callProject.js";
import { isProjectFreeTool, projectFreeTools } from "../../src/platform/harness/authorize.js";
import { expandCapabilities, type ToolName } from "../../src/platform/harness/capability.js";
import { ROLE_SPECS } from "../../src/platform/identity/role.js";
import { ALL_PLATFORM_TOOLS, TOOL_INDEX } from "../../src/platform/tools/registry.js";
import { ok, type PlatformTool } from "../../src/platform/tools/types.js";

type Prop = { description?: string; type?: string };

function propsOf(tool: PlatformTool): Record<string, Prop> {
  return (tool.parameters as unknown as { properties: Record<string, Prop> }).properties;
}

function requiredOf(tool: PlatformTool): readonly string[] {
  return (tool.parameters as { required?: string[] }).required ?? [];
}

function toolOf(name: ToolName): PlatformTool {
  const t = TOOL_INDEX.get(name);
  if (t === undefined) throw new Error(`注册表里没有工具 ${name}`);
  return t;
}

/** 过一遍包装(一次一个;包装不看同批里的其他工具)。 */
function wrap(tool: PlatformTool): PlatformTool {
  return withCallProjectArg([tool])[0]!;
}

// ══════════════════════════════════════════════════════════════════

describe("resolveCallProject · 这次调用挂哪个项目", () => {
  const base = {
    conversationProjectId: "p_talk" as string | null,
    toolDeclaresProjectId: false,
  };

  it("不是面向甲方的角色:没带 projectId ⇒ 项目 = 对话挂的,参数**原样**(同一个对象)", () => {
    const args = { x: 1 };
    const r = resolveCallProject({ ...base, args, clientFacing: false });
    expect(r).toEqual({ ok: true, projectId: "p_talk", args });
    if (r.ok) expect(r.args, "不许拷一份再改 —— 那会让『原样透传』变成另一份定义").toBe(args);
  });

  it("不是面向甲方的角色:带的恰好是自己这个项目 / 空串 ⇒ 也当没带,原样(与工具自己的读法 `?? 当前项目` 一致)", () => {
    for (const same of ["p_talk", ""]) {
      const args = { projectId: same, x: 1 };
      const r = resolveCallProject({ ...base, args, clientFacing: false });
      expect(r, `projectId=${JSON.stringify(same)}`).toEqual({ ok: true, projectId: "p_talk", args });
      if (r.ok) expect(r.args).toBe(args);
    }
  });

  it("不是面向甲方的角色:点名了**别的**项目 ⇒ 拒(一次会话属于一个项目;此前只有 board_* 两个工具自己守着这道闸)", () => {
    const r = resolveCallProject({ ...base, args: { projectId: "p_other", x: 1 }, clientFacing: false });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("denied");
      expect(r.message).toContain("本次会话属于项目 p_talk");
      expect(r.message).toContain("不能办项目 p_other 的事");
      expect(r.message, "说清下一步:办当前项目就别带").toContain("别带 projectId");
    }
  });

  it("不是面向甲方的角色、对话没挂项目 ⇒ 不在这里拒(那种上下文里它们只有不用项目的工具,参数原样留给工具)", () => {
    const args = { projectId: "p_other", query: "q" };
    const r = resolveCallProject({ ...base, conversationProjectId: null, args, clientFacing: false });
    expect(r).toEqual({ ok: true, projectId: null, args });
  });

  it("没带 projectId ⇒ 项目 = 对话挂的,参数原样", () => {
    const args = { question: "q" };
    const r = resolveCallProject({ ...base, args, clientFacing: true });
    expect(r).toEqual({ ok: true, projectId: "p_talk", args });
  });

  it("没带、对话也没挂项目 ⇒ 项目是 null(交给出面去拒并指路,不在这里编一个)", () => {
    const r = resolveCallProject({
      args: {}, conversationProjectId: null, clientFacing: true, toolDeclaresProjectId: false,
    });
    expect(r).toEqual({ ok: true, projectId: null, args: {} });
  });

  it("带了、工具自己没声明 ⇒ 项目 = 它,并从交给工具的参数里**剥掉**(工具不认识它)", () => {
    const args = { projectId: "p_other", text: "hi" };
    const r = resolveCallProject({ ...base, args, clientFacing: true });
    expect(r).toEqual({ ok: true, projectId: "p_other", args: { text: "hi" } });
    // 传进来的参数对象一个字没改(剥是在拷贝上做的)
    expect(args).toEqual({ projectId: "p_other", text: "hi" });
  });

  it("带了、工具自己声明了 ⇒ 项目 = 它,参数**不剥**(留给工具自己读 —— 它要拿这个 id 去查)", () => {
    const args = { projectId: "p_other" };
    const r = resolveCallProject({ ...base, args, clientFacing: true, toolDeclaresProjectId: true });
    expect(r).toEqual({ ok: true, projectId: "p_other", args });
    if (r.ok) expect(r.args).toBe(args);
  });

  it("projectId 形状不对(空串 / 数字 / null / 对象 / 布尔)⇒ 拒绝,并在拒绝里指路 project_list", () => {
    for (const bad of ["", 42, null, { id: "p" }, true]) {
      const r = resolveCallProject({ ...base, args: { projectId: bad }, clientFacing: true });
      expect(r.ok, `projectId=${JSON.stringify(bad)} 不该被接受`).toBe(false);
      if (!r.ok) {
        expect(r.code, "形状不对是参数错(改了就能重试),不是「不该办那个项目的事」").toBe("invalid_args");
        expect(r.message).toContain("projectId");
        expect(r.message, "拒绝要说清下一步(8-F)").toContain("project_list");
      }
    }
  });

  it("形状不对时不是面向甲方的角色也**不**替它判 —— 它那份是原样透传(上一条只管业务经理)", () => {
    const r = resolveCallProject({ ...base, args: { projectId: "" }, clientFacing: false });
    expect(r).toEqual({ ok: true, projectId: "p_talk", args: { projectId: "" } });
  });
});

describe("withCallProjectArg · 交给 SDK 的那一份工具定义", () => {
  it("**不用项目的工具原样**(返回的是同一个对象)—— 名单取自 `projectFreeTools()`,这里不另抄一份", () => {
    expect(projectFreeTools().length, "正样本自检:名单解析为空就是空转").toBeGreaterThan(0);
    for (const name of projectFreeTools()) {
      const original = toolOf(name);
      expect(wrap(original), `${name} 不用项目,不该被包`).toBe(original);
    }
    // 名单上的名字都必须真的存在(写错一个名字 = 那个工具静默不被包 / 不被放行)
    for (const name of projectFreeTools()) expect(ALL_PLATFORM_TOOLS.some((t) => t.name === name)).toBe(true);
    // 列项目必须在名单上:没挂项目的对话里它得先能列出项目,才谈得上「带上 projectId」——
    // 拿掉它就是一个死结(拒绝信息叫它先用 project_list 查,而 project_list 自己就被拒)。
    expect(projectFreeTools()).toContain("project_list");
  });

  it("自己没声明的(ask_client)⇒ 多一个**可选** `projectId`;原来的参数都在", () => {
    const original = toolOf("ask_client");
    const before = Object.keys(propsOf(original));
    expect(before, "前置:ask_client 自己没有这个参数").not.toContain(CALL_PROJECT_ARG);

    const wrapped = wrap(original);
    expect(Object.keys(propsOf(wrapped)).sort()).toEqual([...before, CALL_PROJECT_ARG].sort());
    const added = propsOf(wrapped)[CALL_PROJECT_ARG]!;
    expect(added.type).toBe("string");
    expect(requiredOf(wrapped), "可选 —— 挂了项目的对话里不带就是缺省项目").not.toContain(CALL_PROJECT_ARG);
    // 说明要同时说清两件事:不带是什么、没挂项目时怎么办
    expect(added.description).toContain("这条对话挂的项目");
    expect(added.description).toContain("必须带");
    expect(added.description).toContain("project_list");
  });

  it("自己声明了的(board_list)⇒ 参数清单**不变**(没有第二个),只把说明换成统一那一句", () => {
    const original = toolOf("board_list");
    expect(declaresProjectId(original), "前置").toBe(true);
    expect(propsOf(original)[CALL_PROJECT_ARG]!.description, "前置:原件写的是「缺省 = 当前项目」")
      .toContain("当前项目");

    const wrapped = wrap(original);
    expect(Object.keys(propsOf(wrapped))).toEqual(Object.keys(propsOf(original)));
    expect(propsOf(wrapped)[CALL_PROJECT_ARG]!.description).not.toContain("当前项目");
    expect(requiredOf(wrapped)).toEqual(requiredOf(original));
  });

  it("所有项目内工具的 `projectId` 说明是**同一句**(不包出来的与换过说明的逐字相等)", () => {
    const sentence = propsOf(wrap(toolOf("ask_client")))[CALL_PROJECT_ARG]!.description;
    for (const name of ["board_list", "project_read", "work_create", "convene"] as const) {
      expect(propsOf(wrap(toolOf(name)))[CALL_PROJECT_ARG]!.description, name).toBe(sentence);
    }
  });

  it("原对象带的选项(additionalProperties / title)原样带走,只多一个属性", () => {
    const synthetic: PlatformTool = {
      name: "ask_client",
      capability: "client.ask",
      description: "测试",
      parameters: Type.Object({ question: Type.String() }, { additionalProperties: false, title: "问" }),
      run: () => ok("x"),
    };
    const w = wrap(synthetic);
    const params = w.parameters as Record<string, unknown>;
    expect(params["additionalProperties"]).toBe(false);
    expect(params["title"]).toBe("问");
    expect(Object.keys(propsOf(w)).sort()).toEqual(["projectId", "question"]);
  });

  it("**原件一个字节没动**(角色简报 / `GET /api/harness` 的工具表读的是原件)", () => {
    const snapshot = new Map<string, string>();
    for (const [name, tool] of TOOL_INDEX) snapshot.set(name, JSON.stringify(tool.parameters));
    for (const tool of ALL_PLATFORM_TOOLS) wrap(tool);
    for (const [name, tool] of TOOL_INDEX) {
      expect(JSON.stringify(tool.parameters), name).toBe(snapshot.get(name));
    }
    expect(propsOf(toolOf("ask_client"))[CALL_PROJECT_ARG], "ask_client 的原件仍然没有这个参数").toBeUndefined();
  });

  it("全量不变式:业务经理的每个工具,包完之后 —— 不用项目的没有这个参数(`conversation_list` 的那个是筛选条件),其余都有", () => {
    const names = expandCapabilities(ROLE_SPECS.business_manager.ceiling);
    expect(names.length).toBeGreaterThan(0);
    let projectFree = 0;
    let withArg = 0;
    for (const name of names) {
      const has = propsOf(wrap(toolOf(name)))[CALL_PROJECT_ARG] !== undefined;
      if (isProjectFreeTool(name) && name !== "conversation_list") {
        expect(has, `${name} 不用项目,不该让模型以为必须带 projectId`).toBe(false);
        projectFree += 1;
      } else {
        expect(has, `${name} 是项目内工具,模型得看得见这个参数才会带`).toBe(true);
        withArg += 1;
      }
    }
    expect(projectFree).toBe(projectFreeTools().length - 1);
    expect(withArg).toBe(names.length - projectFree);
  });

  it("自己声明 `projectId` 的是 16 个(15 个项目内工具 + 当筛选条件的 conversation_list)—— 数量钉住,防无声漂移", () => {
    const own = ALL_PLATFORM_TOOLS.filter((t) => declaresProjectId(t)).map((t) => t.name).sort();
    expect(own).toHaveLength(16);
    expect(own).toContain("conversation_list");
    expect(own).toContain("board_write");
    expect(own).toContain("change_propose");
  });
});

describe("callProjectHint · 被拒之后告诉它下一步", () => {
  const reasons = ["no_such_agent", "no_such_project", "agent_not_assigned", "role_unknown"] as const;

  it("不是面向甲方的角色 ⇒ 一律不附(它的调用不会点名别的项目,附了就是 Noise)", () => {
    for (const reason of reasons) expect(callProjectHint(false, reason)).toBe("");
  });

  it("项目不存在 ⇒ 叫它用 project_list 查到正确的 id", () => {
    const hint = callProjectHint(true, "no_such_project");
    expect(hint).toContain("project_list");
    expect(hint).not.toContain("成员");
  });

  it("不是那个项目的成员 ⇒ 说清「这条对话挂的项目不用带 projectId」(不是叫它去查 id)", () => {
    const hint = callProjectHint(true, "agent_not_assigned");
    expect(hint).toContain("不是这个项目的成员");
    expect(hint).toContain("不用带 projectId");
    expect(hint).not.toContain("project_list");
  });

  it("装配类的原因(找不到 agent / 角色不认识)⇒ 不附提示 —— 那不是模型能自纠的事", () => {
    expect(callProjectHint(true, "no_such_agent")).toBe("");
    expect(callProjectHint(true, "role_unknown")).toBe("");
  });
});
