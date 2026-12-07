/**
 * 一次工具调用挂在哪个项目(领域模型重构批 5,2026-12-06)—— **纯函数**,会话包装层
 * (`agentRuntime/pi/session.ts` 的逐调用包装)只调它,自己不含逻辑。
 *
 * ── 它换掉的那条规则 ────────────────────────────────────────────
 *
 * 在此之前「工具 = 能力 × 作用域」里的作用域只有一个来源:**这条会话所在的那个项目**。
 * 对四个执行 / 管理角色这没问题(它们只在某个项目里被叫醒);对业务经理不成立 ——
 * 它管着很多项目,而甲方在**任意一条对话**里都可能问「另一个项目怎么样了」。
 * 2026-12-06 之前的处置是「没挂项目的对话只给三项能力」,于是它在那种对话里连
 * `project_read` 都调不了,而任务正文却写着「要细节用 `project_read`」(调了就被拒)。
 *
 * 现在:面向甲方的角色(只有业务经理)的调用,参数里的 `projectId` 优先,其次这条对话
 * 挂的项目。项目是否存在、它是不是这个角色的成员、项目还在不在进行中,都不在这里判 ——
 * 那是 `buildToolContext` 与 `scopeGateAtCall` 的事(各只有一处判据)。
 *
 * **其余四个角色:一次会话属于一个项目。** 它们的项目永远是这条对话挂的那个;调用参数里点名了
 * **别的**项目 ⇒ 拒(2026-12-07)。在此之前只有 `board_list` / `board_write` 自己带这道闸,另外 13 个
 * 自带 `projectId` 的工具对它们是「参数指向哪个项目就读写哪个项目」,不校验成员 —— 同一条规则
 * (「真需要跨项目时那该是另一个会话」,见 `tools/blackboard.ts` 那道闸的注释)只有两个工具在守。
 * 现在`resolveCallProject` 一处守全部;那两道旧闸留着作纵深防御(直接派发不经会话包装层时还在)。
 */
import { Kind, Type, type TObject, type SchemaOptions } from "@sinclair/typebox";
import type { PlatformTool } from "../tools/types.js";
import { isProjectFreeTool } from "../harness/authorize.js";

export const CALL_PROJECT_ARG = "projectId";

/** 给模型看的参数说明(所有被包的工具共用一句 —— 它们的语义是同一个)。 */
const CALL_PROJECT_DESC =
  "这次调用挂在哪个项目上。缺省 = 这条对话挂的项目;这条对话没挂项目时**必须带**" +
  "(项目 id 用 project_list 查)。项目内的工具都收这个参数";

/** 这个工具自己的参数里就声明了 `projectId`(如 `project_read`:「缺省 = 当前项目」)。 */
export function declaresProjectId(tool: PlatformTool): boolean {
  const props = (tool.parameters as { properties?: Record<string, unknown> }).properties;
  return props !== undefined && CALL_PROJECT_ARG in props;
}

/**
 * 给一批**项目内**工具的参数统一一个可选 `projectId`。
 *
 * 为什么在这里包、不去逐个改 25 个工具的签名:这个参数的语义对每个项目内工具都一样
 * (「这次调用挂哪个项目」),属于**调用层**的事;写进每个工具就成了 25 份要说一致的描述。
 *
 * 三种情况:
 *   · 不用项目的工具(`harness/authorize.ts` 的 `PROJECT_FREE_TOOLS`:立项 / 列项目 / 记忆 / 翻对话)
 *     **原样** —— 它们没有项目可挂。给它们包上,参数说明里那句「这条对话没挂项目时**必须带**」
 *     就成了一句会让模型去编 id 的假话:第一个项目都还没建的那条对话里,它没有任何 id 可带
 *     (2026-12-06 写哨兵时对着 `project_open(projectId?)` 这个形状发现的)。
 *     `conversation_list` 自己声明的那个 `projectId` 是**筛选条件**(「只列挂在这个项目上的对话」),
 *     同理不能动。
 *   · 自己声明了 `projectId` 的 15 个(`declaresProjectId`)—— 不多加,只把说明换成下面那一句:
 *     原件写的是「缺省 = 当前项目」,而没挂项目的对话里没有「当前项目」,那句话会让模型不带。
 *   · 其余 —— 多加一个可选 `projectId`。
 *
 * ⚠️ 只改**交给 SDK 的那一份定义**:`TOOL_INDEX` 里的原件一个字节不动 ——
 * 角色简报 / `GET /api/harness` 的工具表读的是原件,别让它们跟着调用层的包装变。
 * 原对象的其余选项(`additionalProperties` / `title` 之类)原样带走,只多一个属性。
 */
export function withCallProjectArg(tools: readonly PlatformTool[]): PlatformTool[] {
  return tools.map((tool) => {
    if (isProjectFreeTool(tool.name)) return tool;
    // typebox 的对象在运行期就是 `{ [Kind]: "Object", type: "object", properties, required, ...选项 }`;
    // `required` 由新的 properties 重算,不带走旧的。
    const { [Kind]: _kind, type: _type, properties, required: _required, ...rest } = tool.parameters as TObject;
    return {
      ...tool,
      parameters: Type.Object(
        {
          ...properties,
          // 写在展开之后:原本就有的那一个被这一个覆盖(键的位置不变),没有的多出来。
          [CALL_PROJECT_ARG]: Type.Optional(Type.String({ description: CALL_PROJECT_DESC })),
        },
        rest as SchemaOptions,
      ),
    };
  });
}

export interface CallProjectInput {
  readonly args: Readonly<Record<string, unknown>>;
  /** 这条对话挂的项目;`null` = 没挂项目。 */
  readonly conversationProjectId: string | null;
  /** 面向甲方的角色才按参数里的 `projectId` 换项目;其余角色点名别的项目会被拒(见函数注释)。 */
  readonly clientFacing: boolean;
  /** 这个工具自己的参数里声明了 `projectId` —— 那就不剥,留给工具自己读。 */
  readonly toolDeclaresProjectId: boolean;
}

export type CallProjectResolution =
  | {
      readonly ok: true;
      /** 这次调用按哪个项目组装上下文;`null` = 没有(对话没挂项目、调用也没带)。 */
      readonly projectId: string | null;
      /** 真正交给工具的参数。 */
      readonly args: Readonly<Record<string, unknown>>;
    }
  | {
      /** `invalid_args` = 参数形状不对(改了就能重试);`denied` = 这次调用不该发生在那个项目上。 */
      readonly ok: false;
      readonly code: "invalid_args" | "denied";
      readonly message: string;
    };

/**
 * 解出这次调用挂在哪个项目,并给出交给工具的参数。
 *
 *   · **不是面向甲方的角色**(其余四个)⇒ 项目 = 对话挂的,参数原样 —— 除非点名了**别的**项目:
 *     那是拿错了 id(首跑真机实测过:模型对着一个可选参数自己猜了一个),拒,并说清这条会话属于谁。
 *     没带、空串、恰好是自己这个项目 ⇒ 都当没带(与工具自己的读法 `?? 当前项目` 一致);
 *   · 没带 `projectId` ⇒ 项目 = 对话挂的,参数原样;
 *   · 带了 ⇒ 它必须是**非空字符串**(存在与否由 `buildToolContext` 判),项目 = 它;
 *     这个 `projectId` 不是工具自己声明的 ⇒ 从参数里剥掉(工具不认识它,不该看见)。
 */
export function resolveCallProject(input: CallProjectInput): CallProjectResolution {
  if (!input.clientFacing) {
    const named = input.args[CALL_PROJECT_ARG];
    if (
      input.conversationProjectId !== null
      && typeof named === "string"
      && named !== ""
      && named !== input.conversationProjectId
    ) {
      return {
        ok: false,
        code: "denied",
        message:
          `本次会话属于项目 ${input.conversationProjectId},不能办项目 ${named} 的事。` +
          "要办当前项目就别带 projectId(它是可选的,缺省即当前项目);" +
          "别的项目的事由那个项目里的会话去办",
      };
    }
    return { ok: true, projectId: input.conversationProjectId, args: input.args };
  }
  const raw = input.args[CALL_PROJECT_ARG];
  if (raw === undefined) {
    return { ok: true, projectId: input.conversationProjectId, args: input.args };
  }
  if (typeof raw !== "string" || raw === "") {
    return { ok: false, code: "invalid_args", message: "projectId 必须是项目的 id(非空字符串;有哪些项目用 project_list 查)" };
  }
  if (input.toolDeclaresProjectId) {
    return { ok: true, projectId: raw, args: input.args };
  }
  const args: Record<string, unknown> = { ...input.args };
  delete args[CALL_PROJECT_ARG];
  return { ok: true, projectId: raw, args };
}

/**
 * `buildToolContext` 拒了一次调用时,附给模型的**下一步**。
 *
 * 只有面向甲方的角色用得上(它的调用可能点名别的项目);理由按失败原因说,
 * 不编:「找不到项目」= id 不对,「不是成员」= id 对了但那不是它的项目。
 * 其余失败(找不到 agent / 角色不认识)是装配问题,不附提示。
 */
export function callProjectHint(
  clientFacing: boolean,
  reason: "no_such_agent" | "no_such_project" | "agent_not_assigned" | "role_unknown",
): string {
  if (!clientFacing) return "";
  switch (reason) {
    case "no_such_project":
      return " —— 项目 id 不对:用 project_list 查到正确的 id 再试";
    case "agent_not_assigned":
      return " —— 你不是这个项目的成员;这条对话挂的项目不用带 projectId";
    default:
      return "";
  }
}
