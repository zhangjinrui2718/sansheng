/**
 * 可见文字预算 —— 「核心且简洁」的仪器(2026-11-12,Wave 6)
 *
 * ── 用户要的是什么(原话,paraphrased)──────────────────────────
 *
 * 「展示的信息需要核心且简洁,不要在 UI 上面堆大量的文字。」
 *
 * ⚠️ 这是**一句判据**,而一句判据没有仪器就一定会漂回去:每一次「顺手加一句
 * 说明」单看都合理,叠起来就是原来那堵墙。所以这一份测试把「屏上有多少中文」
 * 变成 **per-file ratchet**:只许减,不许增。
 *
 * ── 计数口径 ──────────────────────────────────────────────────
 *
 *   · 每个 `web/src` 的 `.ts/.tsx`,剥掉注释与 import 之后数中文字符;
 *   · 注释里的字不算(那是给读代码的人的,`annotation-budget.test.ts` 管屏上那部分);
 *   · **没有豁免**(2026-12-07,企业级打磨 P3):此前 `lib/glossary.ts` 与 `features/about/AboutPage.tsx`
 *     不计数,理由是「那是出处与判据,不是散文」—— 而它们其实一直**整页上屏**(关于页 6690 字)。
 *     词语表重写成「哪个词 / 一句话 / 多说一句」、关于页重写成使用指南之后,两个字段的字照常计数。
 *
 * ── 起点(2026-11-12,Wave 6 实测)────────────────────────────
 *
 *   Wave 6 前 9,809 → Wave 8 后 9,270 → Wave 9 登记两笔(设置页切换历史 +79、成本参考线 +22)。
 *   同时:悬停超集(模板 `title`)8 处超标全压进 ≤ 40 字
 *   (`annotation-budget.test.ts` 规则 ⑩);平台记录长正文默认夹紧
 *   (`ProjectDetail.NoticeBody`);确认弹窗长文案收进默认折叠的 Disclosure。
 *
 * 基线表是 ratchet:**把文字变短之后,请把对应数字改小**;任何一条变红都意味着
 * 有人往屏上加了一段没被斟酌过的字。
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const WEB_SRC = join(process.cwd(), "web/src");

/** 与 `annotation-budget.test.ts` 同一条剥注释纪律(注释里的字不是屏上的字)。 */
function stripComments(src: string): string {
  return (
    src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/(^|[^:"'`\\])\/\/[^\n"'`]*$/gm, "$1")
  );
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".tsx") || p.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** 豁免清单 —— 2026-12-07 起为空:上屏的字一律计数。要加一条先问:它真的不上屏吗? */
const EXEMPT = new Set<string>();

const cjkCount = (s: string): number => (s.match(/[\u4e00-\u9fff]/g) ?? []).length;

/** 基线(2026-11-12,Wave 6 收口后的实测值;只许往下改)。 */
const BASELINE: Record<string, number> = {
  "App.tsx": 0,
  "components/brand/Seal.tsx": 2,
  // 2026-11-25(补话):136 → 149(+13,状态行「正在回答 · 现在发的话会补进这一轮 ·
  // Esc 中断」—— 对方正在回答而输入框可用时,这句话必须在屏上,否则用户不知道
  // 现在发的话走哪一条;回归 tests/web/steer-note.test.ts)。
  "features/chat/ChatComposer.tsx": 148,
  // 2026-11-17(IA v4 走检):317 → 329(+12,头部「详情」入口;placeholder 键位段删除)
  // 2026-11-20(v5):329 → 316 —— 右栏与流尾提示退场,行动区上移(见 git log)。
  // 2026-11-25(补话):316 → 355(+39,全是新 UI 的功能文字:输入框占位
  // 「他正在回答 —— 现在发的话会补进这一轮…」+ 提示行「这句话已经补进当前这一轮 ——
  // 他做完手上的事就能看到。」—— 回答期间输入框从禁用变成可发,这两句是用户判断
  // 「现在发的话走哪一条」的唯一依据;回归 tests/web/steer-note.test.ts)。
  // 2026-12-05(业务经理那条流,批 1.2):355 → 380(+25,全是跨项目那一页的功能文字:
  // 范围标题「全部对话 / 看全部」、输入区「发给 · 不指定项目 · 谈新项目 / 只看这个项目」、
  // 四种「现在发不了」的占位 —— 项目列表还在加载 / 正在打开这个项目 / 地址里的项目
  // 不在列表里 / 项目列表读不到;「↻ 重新谈」那一枚按钮退场。没有悬停、没有解释段;
  // 回归 tests/web/bm-page.test.ts)。
  // 2026-12-05(领域模型重构批 1):380 → 382(+2,「详情」入口的悬停改成列六个分段的名字 ——
  // 项目详情不再是一整页,那一个链接通向哪里要说清;回归 tests/web/stream-cards.test.ts)。
  // 2026-12-06(领域模型重构批 4):382 → 287(−95)—— 对话页成了「单条对话」:
  // 「发给」下拉与它的四种占位、范围标题、换项目小标题全部退场(发给谁由打开的是哪条
  // 对话决定);新对话草稿的占位一句仍在。回归 tests/web/bm-page.test.ts。
  "features/chat/ChatSurface.tsx": 287,
  // ── 2026-12-06(领域模型重构批 4):业务经理页 = 对话历史 + 单条对话。──
  // 用户新增的一屏(原话「业务经理需要有对话历史」):左栏**对话列表** —— 「+ 新对话」
  // 与它的悬停一句、四个分组名、每行的未读点 / 「等你 N」/ 归档与取回(各带一句悬停或
  // aria)、三种状态(加载中 / 还没有对话 / 列表读不到 + 重试)。没有解释段;
  // 回归 tests/web/conversation-rail.test.ts。
  "features/chat/ConversationRail.tsx": 121,
  // 2026-12-07(企业级打磨 P2 · 读面如实 + 空态 / 错误态):对话页的错误条(一句话 + 下一步;原话与错误码折叠)。
  "features/chat/ErrorNotice.tsx": 4,
  // 2026-12-07(企业级打磨 P3):关于页重写成使用指南(怎么开始 / 该你表态的四件事 / 怎么读屏幕 / 词语 / 已知限制 / 本机信息);
  // 词语与限制的字在 `lib/glossary.ts`。此前豁免不计数(那一版 34 条连着 id、文件路径、端点全文)。
  "features/about/AboutPage.tsx": 382,
  // 同批:关于页「本机信息」那一段的判据(版本 / 模型 / 数据目录 / 工作目录;读不到带重试)。
  "features/about/localInfo.ts": 16,
  "features/chat/Markdown.tsx": 0,
  // 2026-11-17(D3):「计划」卡 —— 新 UI(目标/判据摘要 + 拆解清单 + 确认开工)。
  // 2026-11-20(v5):117 → 57 —— band 形态退场,卡身随表态卡进流(判据在
  // entities/streamCards.ts),works 取数上移到 ChatSurface(组件只收 props)。
  "features/chat/PlanConfirmCard.tsx": 51,
    // 2026-11-17(文案裁决):103 → 128(+25,HiddenNotice 的落点指引移进悬停 ——
  // 屏上散文退场,指针保留在 title)。2026-11-20(v5):流尾「读不到」行不加悬停
  // (可见正文由判据层给出),维持 128。
  // 2026-12-05(业务经理那条流,批 1.2):124 → 163(+39:往回翻的「加载更早的消息」与
  // 它的三态、流没取回时的「加载中 / 对话读不到 + 重试」、手上还有东西但最新一段
  // 没取到时的那一行 —— 读面有了游标之后这三样都是新 UI 的必需字;回归
  // tests/web/bm-page.test.ts)。
  "features/chat/MessageList.tsx": 164,
  // 2026-11-20(v5):表态卡的渲染层 —— 可操作卡复用三份既有卡身,塌缩事实行
  // 是居中小字;悬停一律不加(⑨ 的条数棘轮)。
  // 2026-11-20(v5 Wave B):32 → 40(+8,验收卡的「查看正文/收起正文」——
  // 流内展开的最小一对按钮;正文懒加载,点开才取)。
  // 2026-11-21(V2):可操作卡退场 → 行动区(ActionRail,四状态点一行摘要 +
  // 展开 verb)+ StreamFacts(塌缩事实行,文案从 v5 逐字继承,40→24 是可操作
  // 卡文案随卡身搬走)。
  // 2026-12-05(批 1.2):50 → 42 —— 行动区跨项目之后屏上的字没多(项目名是数据)。
  "features/chat/ActionRail.tsx": 34,
  // 2026-11-21(工件一等公民):交付序列页 —— 裁决态行/空态/引导的功能性文字。
    // 2026-11-21(批次3):行内验收(待你验收⇒工件上直接展开)+ 已被替代降淡。
    // 2026-11-22(在跑标记):134 → 194(+60:「在跑」二字 + 两条悬停判据 ——
    // 呼吸点/灰点本体不带字,文字全部在 title,与工作项页 DAG 同一套措辞)。
    // 2026-11-29(交付物放到飞书,041):194 → 178(裁决态的五句话搬进 entities/deliverables.ts
    // —— 交付物页与这里是同一份判据,同一个状态不许有两种说法)。
  // 2026-12-05(领域模型重构批 1):178 → 157(−21)—— 成为项目详情的「工件」分段:
  // 页标题与项目名退场(它们在详情页头),「只看交付物」的切换留着。
  "features/artifacts/ArtifactFlow.tsx": 146,
  // 2026-11-29(交付物放到飞书,041):「交付物」页 —— 一个项目的全部交付物在一处(用户原话
  // 「让我验收的东西,我都找不到在哪里」)。页头两个数、视图切换两个标签、每张卡的
  // 状态/飞书地址/查看正文/验收/裁决历史、三种空态与「飞书此刻连不上」一行。没有悬停。
  // 2026-12-05(领域模型重构批 1):208 → 188(−20)—— 成为项目详情的「交付物」分段:
  // 页标题退场(在详情页头),左边只留「交付物」+ 一个 `?`(词汇表条目换了读者)。
  // 2026-12-07(评审):188 → 180(−8)—— 「未验收 · 项目已收口」这句话搬进判据层
  // (`deliverableVerdictOf`,与「工件」页同一份;总量不变,只是换了住处)。
  // 2026-12-07(企业级打磨 · 基础规矩):180 → 186(+6)—— 视图切换改成分段控件,多一个
  // 无障碍标签「交付物的筛选」。
  "features/deliverables/DeliverableBoard.tsx": 186,
  // ── 2026-12-05(领域模型重构批 1):项目 = 列表 → 点开看详情(`features/projects/`)。──
  // 用户新增的一屏:**列表页**(93:每行 = 名字 + 徽标 + 目标摘要 + 计数,「+ 谈新项目」,
  // 空 / 加载 / 读不到三种状态)+ **详情外壳**(36:回列表、分段页签、「对话」入口)+
  // 「找不到这个项目」那一屏(15)+ 六个分段的名字(14)。没有解释段,每句都是一个
  // 要看的东西或一个动作。
  "features/projects/ProjectListPage.tsx": 102,
  "features/projects/ProjectDetailPage.tsx": 32,
  "features/projects/ProjectsPage.tsx": 15,
  "features/projects/sections.ts": 14,
  // 这一页显示哪一屏 / 哪个错误算列表加载失败 —— 纯判据,屏上没有字。
  "features/projects/screen.ts": 0,
  // 原 routes/ProjectDetail.tsx(666)拆成两半:概览(73)+ 记录(475),成本那一段(124)
  // 抽成共用件 —— 两块各取一次。672 对 666:+6 是「成本详单」那一节的标题与空态
  // (原先是折叠在汇总里的,现在它住在「记录」分段,要自己立标题)。
  "features/projects/ProjectOverview.tsx": 74,
  // 2026-12-07(企业级打磨 · 基础规矩):476 → 483(+7)—— 无障碍标签「平台记录的筛选」。
  "features/projects/ProjectRecords.tsx": 485,
  // 2026-12-07(评审):124 → 134(+10)—— 「成本详单」的标题与空态写明窗口(「最近 N 天」):
  // 详单只取最近 7 天,而概览的全历史写着 26 回合,空态却只说「没有详单」,两处对不上。
  "features/projects/Cost.tsx": 122,
  "features/chat/StreamFacts.tsx": 24,
  "features/chat/ThinkingBlock.tsx": 25,
  "features/chat/ToolCallCard.tsx": 0,
  // 2026-11-20(v5):Inbox.tsx(111)与 ChatRightRail.tsx(0)退役 —— 收件箱
  // 融合队列被「表态卡进流」取代(判据在 entities/streamCards.ts,见下面那条)。
  "features/chat/ClientQuestionCard.tsx": 188,
  // 2026-11-17(F3):125 → 151(+26,「已答复 · 业务经理整理中」一行 + 判据注释
  // 进了 title;对照 S-A 的删减净下降)。
  "components/dashboard/DashboardCards.tsx": 17,
  // 2026-11-20(v5 Wave B):484 → 468 —— 一级条目拼接行被交付时点文件树取代
  // (树 + 选中预览;新增文案砍掉了悬停与尾巴短语后净降)。
    // 2026-11-21(批次3):验收面板抽成共享件(行动区+工件序列两处消费)。
    // 2026-11-29(交付物放到飞书,041):8 → 13(+5:验收前先给一个「在飞书打开」——
    // 甲方在手机上点开的就是它,验收该先看的是它而不是沙箱里的正文)。
  "components/deliverable/AcceptancePanel.tsx": 13,
  "components/deliverable/CodeService.tsx": 468,
  // 2026-11-20(v5 Wave B):从 features/works/WorksSection.tsx 搬出(流内展开共用一份),
  // 裸 <pre> 换 markdown;三态判据逐字继承。
  "components/deliverable/ArtifactTextBody.tsx": 53,
  // 2026-11-20(v5 Wave B):流内展开的正文挂载点(按 bodyMode 分发;只有正文,
  // 结构化详情仍在抽屉)。
  "components/deliverable/InlineDeliverableBody.tsx": 13,
  "components/deliverable/ContentDriftNote.tsx": 30,
  "components/deliverable/DeliveryVerdictActions.tsx": 272,
  "components/deliverable/HtmlReport.tsx": 113,
  // 2026-11-17(IA v4 走检):256 → 239(描述句「只在实时流里看得见…」退场)
  "components/members/AgentConversations.tsx": 239,
  // 2026-11-25(轨迹逐条落库):107 → 139(+32:未收口回合的「未结束」标记 + 说明行
  // 「行会继续增加…」+ 折叠标题里的「N 个未结束」计数 —— 这一块默认收起,
  // 不展开也要看得出有回合在长;回归 tests/web/turn-log-refresh.test.ts)。
  "components/members/AgentTurnLog.tsx": 134,
  // 2026-11-14:1051 → 332。编辑器 / 纯判据 / 告警与工具面段落 / 有状态工作台
  // 搬去 `components/harness/`(那边逐文件登记),本文件只剩成员页那张卡的形状
  // 与入口链接 —— 是搬家,不是删文案。
  "components/members/RoleHarness.tsx": 337,
  "components/members/ToolTable.tsx": 84,
  // ── 2026-11-14:「Harness 管理」(features/harness/HarnessManagePage.tsx)把可复用件抽成
  //    components/harness/ 四份 —— 逐文件登记:
  //    judgments 144(纯判据,大部分是从 RoleHarness 搬来的措辞)+ PromptUnitEditor
  //    395(编辑器,逐字搬来)+ Blocks 265(告警 / 工具面 / 常量,逐字搬来;
  //    净新增的是「路径 / allow / deny」三行与「直接编辑文件」一句 —— 旧版这些
  //    信息在悬停里,现在摆上看得见的地方)+ 工作台 0。
  "components/harness/Blocks.tsx": 344,
  "components/harness/HistoryPanel.tsx": 41,
  "components/harness/PromptUnitEditor.tsx": 391,
  "components/harness/judgments.ts": 144,
  "components/harness/useHarnessWorkspace.ts": 0,
  // 2026-11-28(自己的仓库与经验库,040):成员页角色 harness 卡的第二个折叠块 ——
  // 仓库位置、工具清单(在用 / 已停用 / 格式不对 + 原因)、停用 / 恢复两步确认、
  // 经验条目(检索 / 展开 / 删除两步确认)、两块读面各自的四态话。没有悬停。
  "components/harness/OwnKitSection.tsx": 193,
  "components/harness/useOwnKit.ts": 0,
  //    HarnessManage 139:新页面的屏上字数(段落标题 / 全局状态 / 左列与三段骨架;
  //    状态词全部来自共享判据,这里没有第二套)。四项合计 +245 = 总量基线的增量。
  "features/harness/HarnessManagePage.tsx": 119,
  "components/relations/RelationsRail.tsx": 9,
  // 2026-11-13:供应商切换历史折叠段(343 → 397,+54,逐项斟酌过:摘要 9 +
  // 空态 17 + kind 标签 8 + `what` 4 + 「审计聚合,非结构化遥测」一句 16)。
  // 新功能计入基线,不是放水 —— 那一句注释性文案已压到最短。
  // 2026-11-17(IA v4 走检):397 → 374(顶部描述句退场;cwd 帮助句压成缺省值)
  // 2026-12-04(按角色配模型):374 → 395(+21,「各角色用哪个模型」那一段:标题 +
  // 一句「没选的角色跟随「当前」」+ 「跟随默认」)。这一段是设置页里**唯一**能配
  // 「研究员用强模型 / 工程师用小模型」的地方,不能省;回归 tests/platform/role-models.test.ts。
  // 2026-12-07(评审):395 → 426(+31)—— 改工作目录**要重启才生效**,而回执原来写
  // 「下次发消息生效」(假话):回执改口(+11)+ 字段底下常显「重启前实际在用的是 …」(+20)。
  // 回归 tests/web/settings-cwd-restart.test.ts、tests/platform/settings-cwd.test.ts。
  // 2026-12-07(企业级打磨 P4 · 设置页分段 + 没保存的修改):424 → 88 —— 面板拆成分段外壳,其余各归各的文件(见下面七条)。
  // 外壳剩下的只有:四个分段的名字 + 保存条那几句(「有未保存的修改」/「刚才没有跳转」/ 三个按钮 /
  // 「没保存上」)+ 回执的两句 + 模型目录读不到的那句。
  "components/settings/SettingsPanel.tsx": 88,
  // 同批:表单的判据(思考档的五个中文说法 + 保存之前拦阻的原因 + 列表行上兜底的两个词)。
  "components/settings/settingsForm.ts": 60,
  // 同批:「模型」那一段 —— 一条模型服务的六个标签(名字 / 供应商 / 模型 / 思考深度 / 密钥 / 接口地址)、
  // 占位语、表头两词、空态、按角色指定的五行、「跟随默认」。此前这些位置写的是英文(Provider / Model /
  // API Key / Base URL / off / minimal)—— 英文不进这个计数,换成中文才计进来:数字涨了,屏上的字少了
  // (一条服务从一张六格表单收成一行)。另 +10:目录里找不到的供应商 / 模型在下拉里如实列成
  // 「xxx(目录里没有)」—— 否则下拉显示成「选择供应商」,而值其实还在。
  "components/settings/ModelSection.tsx": 183,
  // 同批:「通用」那一段(显示名 / 工作目录 + 「重启前实际在用的是 …」那一行)。
  "components/settings/GeneralSection.tsx": 52,
  // 同批:「重置」(从「危险区」改名,搬到「通用」最末尾)—— 一句核心 + 默认收起的完整清单(普通话重写,
  // 与 `host/reset.ts` 的清单逐项对齐)+ 确认语 + 结果。
  "components/settings/ResetSection.tsx": 170,
  // 同批:供应商切换历史(原在 SettingsPanel 里,搬出来原样记账)。
  "components/settings/ProviderFailoverHistory.tsx": 59,
  "components/settings/fields.tsx": 0,
  "app/leaveGuard.ts": 0,
  // 2026-11-27(职责,039):设置页「职责」那一段 —— 建职责是它在前端唯一的写面,这一段的字
  // 就是用户看到的全部:表单七个标签、每张卡的「目标 / 下次开工 / 最近一轮 / 必须先问你」
  // 四行、三个按钮。没有悬停、没有解释段(说明在词汇表 settings.duties)。
  "components/settings/DutySection.tsx": 143,
  // 同一批:屏上那几句话的**判据**(下次几点开工 / 上一轮怎么样 / 表单哪里没填)。
  "components/settings/dutyStatus.ts": 105,
  // 2026-11-29(交付物放到飞书,041):设置页「飞书」那一节 —— 开关一句话 + 两句说明 +
  // 根文件夹输入框与按钮 + 状态那一行的四种说法(已连接 / 连不上 / 没装 / 还没核对)。
  // 没有悬停(说明在词汇表 settings.feishu)。
  "components/settings/FeishuSection.tsx": 163,
  // 2026-12-07(企业级打磨 P2 · 读面如实 + 空态 / 错误态):首启那一屏与「设置读不到」那一屏(从 App.tsx 搬来,换了说法并多一屏)。
  "components/settings/SetupScreens.tsx": 59,
  // 2026-11-17(S-A):「本项目」块删除 —— AgentPanel.tsx(52)整个移除。
  // 2026-11-20(v5):ChatRightRail.tsx(0)也退役了 —— 工作台恒两栏。
  "components/shell/EntityInspector.tsx": 8,
  // 2026-11-27(职责,039):210 → 212(+2,职责的工作间项目带一个「职责」标记 ——
  // 不然它在左栏里和一个普通项目长得一样)。
  // 2026-11-29(交付物放到飞书,041):212 → 215(+3:项目行上的「待验收」徽标 ——
  // 它此前只影响分组、不出徽标,左栏看不出哪个项目有货等着验收)。
  // 2026-12-05(业务经理那条流,批 1.2):215 → 77(−138)—— 左栏收成**一份项目列表**:
  // 接待入口那一行、对话线二级、另开一条线的起名框全部退场(项目不再挂在对话下面);
  // 「+ 新建」改成「+ 谈新项目」。分组名、徽标、状态悬停一字没动。
  // 2026-12-05(领域模型重构批 1):77 → 64 —— 分组判据与组名搬进 entities/projectGroups.ts
  // (左栏与项目列表页共用同一份);本栏不再读 store 的「当前项目」,行里只剩转发。
  // 2026-12-06(领域模型重构批 4):64 → 41(−23)—— 「+ 谈新项目」与它那句悬停、
  // 「对话」入口退场(业务经理页的左栏现在是ConversationRail 的对话列表;项目页的
  // 列表只留行与分组)。
  "components/shell/HistoryRail.tsx": 42,
  // 左栏与项目列表页共用的分组判据(组名:在等你 / 在跑 / 停着 / 进行中 / 已收口)。
  "entities/projectGroups.ts": 13,
  // 2026-11-17(F1):37 → 56(+19,Σ 的口径悬停 —— 「本次连接以来;权威值在项目页成本段」,
  // 防止把会话内合计读成全历史)。
  // 2026-11-21(V2):导航挪进左栏,TopBar 只剩状态条 —— 55 → 54(设置/关于
  // 两个图标 title + aria;成本与连接措辞原样)。
  "components/shell/TopBar.tsx": 54,
  // ── 2026-11-21(V2 外壳):AppShell(折叠钮 title/aria)与 Sidebar(五枚
  //    导航标签 —— 对话/项目/工作项/成员/记忆,功能性文字)逐文件登记。──
  // 2026-11-22(移动端适配):滑出式左栏的 aria/title(打开/收起导航)。
  "app/AppShell.tsx": 30,
  // 2026-11-21(工件一等公民):导航 5→4 项(工作项/成员退到工件内部)。
  // 2026-11-29(交付物放到飞书,041):导航 4→5 项(交付物回到一级:用户要一个
  // 「专门的页面」看交付物并验收)—— 11 → 14(+3,标签「交付物」;徽标里只有数字)。
  // 2026-12-05(批 1.2):14 → 16(+2:导航「对话」改名「业务经理」—— 业务经理独立于
  // 项目,那个入口就是他;徽标里只有数字)。
  // 2026-12-05(领域模型重构批 1):16 → 11(−5)—— 导航 5 → 3 项:交付物 / 工件住进项目详情。
  "app/Sidebar.tsx": 11,
  // 2026-12-07(企业级打磨 P3):14 → 16(+2「重试」)—— 读失败 / 读不到时的重试入口收进底座(给了 `onRetry` 才有)。
  "components/ui/DataState.tsx": 16,
  // 2026-12-07(企业级打磨 P3):12 → 5(−7)—— 弹层里「判据 / 来源」两栏退场,只剩「哪个词 / 一句话 / 多说一句」。
  "components/ui/Help.tsx": 5,
  // 2026-12-07(企业级打磨 P3):词语表 —— 34 条「哪个词 / 一句话 / 多说一句」,按地方分(对话 / 项目 / 成员 / 记忆 / 设置);
  // 出处与判据在每条上方的注释里,不上屏。此前豁免不计数。
  // 2026-12-07(企业级打磨 P4):1,965 → 2,089(+124)—— 三条新词:模型服务 / 思考深度 / 重置
  // (设置页那三处的 `?`,关于页「词语 · 设置」里随之多三行)。
  "lib/glossary.ts": 2089,
  "components/ui/MetadataStrip.tsx": 0,
  "components/ui/primitives.tsx": 0,
  "lib/api.ts": 0,
  "lib/appSocket.ts": 0,
  "lib/artifactGraph.ts": 274,
  // 2026-11-29(交付物放到飞书,041):357 → 355(「等甲方验收」那一档的动作话改短:
  // 验收住在「交付物」页,不再是「对话页右栏」)。
  // 2026-12-05(批 1.2):355 → 359(+4:「待答」那一档的动作话 —— 右下角的「待答」
  // 早已退场,现在答问的地方是对话页输入区上方的行动区;地址同时带上项目坐标)。
  // 2026-12-05(领域模型重构批 1):359 → 370(+11:计数卡的六条悬停改成说「点了去项目详情的
  // 哪一段」+「待验收」那一档的动作话「项目详情的「交付物」里验收」;六张卡的地址改由
  // `toProjectSection` 生成、自带项目)。
  "lib/dashboard.ts": 369,
  // 2026-11-17(D2):82 → 169(+87,「项目此刻」的片段文案生成器 projectNowOf ——
  // 「X 在跑「环节」(N 分钟)/ 在等你 N / 阻塞 N / 还有 N 个角色在跑 / 运行态读不到」;
  // 判据与屏上措辞同层(与 orgState/liveHeadline 同一条先例),词表拆出去会变成两处)。
  // 2026-11-17(IA v4 走检):169 → 105(channelNoteText 短式 + projectNowOf 的 · 串退场)
  "lib/data.ts": 102,
  // app/deepLink.ts 于 2026-12-06(领域模型重构批 4)删除:地址 <-> store 的对齐搬进
  // app/conversationAddress.ts(对话与项目都从地址来;纯接线,屏上没有字)。
  "app/conversationAddress.ts": 0,
  "lib/deliverable.ts": 2,
    // 2026-11-17(D7):143 → 156(+13,环节面板的「质检 · 待质检」一格 ——
  // 只在 review_state = pending 时出现,none/done 是常态不上屏)。
  // 2026-11-29(交付物放到飞书,041):156 → 165(+9:抽屉身份条多一格「飞书文档 · 在飞书打开」——
  // 放到飞书的交付物在抽屉里点得开,不用回交付物页去找)。
  "lib/entityMeta.ts": 167,
  "lib/knowledgeState.ts": 212,
  "shared/lib/markdown.ts": 0,
  "lib/orgState.ts": 343,
  "lib/platformNotices.ts": 22,
  "entities/questionScope.ts": 0,
  // 2026-11-29(交付物放到飞书,041):交付物五步的名字与两句说明(「还没放到飞书」两种)——
  // 交付物页与工件序列行共用的那一份判据。
  // 2026-12-07(评审):38 → 46(+8)—— 「未验收 · 项目已收口」从交付物页搬到这里:
  // 裁决态那一行说什么 / 什么颜色 / 能不能表态收成一份(`deliverableVerdictOf`)。
  // 此前「工件」页不读 `projectClosed`,在已收口的项目里照旧写「待你验收」并给「验收」按钮。
  "entities/deliverables.ts": 46,
  "lib/relations.ts": 110,
  "app/router.ts": 0,
  "shared/lib/scroll.ts": 0,
  // 2026-11-20(v5):表态卡进流的判据层(锚定/塌缩/读不到文案的唯一落点)
  "entities/streamCards.ts": 21,
  // 2026-12-07(企业级打磨 P2 · 读面如实 + 空态 / 错误态):错误怎么上屏的判据(七类供应商故障 + 六个错误码的普通话抬头)与首启判据(四态)。
  "entities/errorDisplay.ts": 116,
  "entities/setup.ts": 0,
  // 2026-12-05(业务经理那条流,批 1.2):跨项目那一页的判据层 —— 屏上的字只有段小标题的
  // 2026-12-06(领域模型重构批 4):8 → 0 —— 那两个兜底(「谈新项目」/ 项目名还没到时的
  // 「项目」)随「一条跨项目的流」退场;这个文件现在只剩接线,屏上没有字。
  "entities/bmStream.ts": 0,
  // ── 2026-12-06(领域模型重构批 4):对话这一层的判据。──
  // 四个分组名(今天 / 7 天内 / 更早 / 已归档)、相对时间的七种说法、页头的两个兜底
  // (「对话」/「新对话」/「正在打开…」)。回归 tests/web/conversations-entity.test.ts。
  // 2026-12-06(批 4 走查):33 → 38(+5)—— 页头多一个如实的兜底「对话读不到」:地址点名了
  // 一个库里没有的对话时,原先被捎带成「新对话」(无头浏览器走查抓到)。
  "entities/conversations.ts": 38,
  // 「一轮」的形状(纯类型)。
  "entities/turn.ts": 0,
  "lib/timeline.ts": 17,
  // 2026-12-07(企业级打磨 · 词汇):168 → 325(+157)—— 多了界面词表哨兵的规则表
  // `UI_TERM_RULES`(每条「该用哪个词」的说明,给 tests/web/ui-vocabulary.test.ts 读,不上屏)。
  "lib/vocab.ts": 349,
  "lib/workGraph.ts": 0,
  "lib/ws.ts": 0,
  "main.tsx": 0,
  // 2026-11-20(v5 Wave D):927 → 578 —— 页签组件退役,活动判据搬到
  // components/members/activity.ts(板与面板共用;下面三条新账)。
  // 2026-12-05(领域模型重构批 1):611 → 599(−12)—— 成为项目详情的「成员」分段:
  // 页标题、项目名与返回链接退场(在详情页头)。
  "features/members/MembersSection.tsx": 591,
  // 活动判据(欠什么/为什么在跑/年龄)—— MemberCard 与 MemberPane 共用。
  // 2026-11-27(职责,039):190 → 204(+14,新待办名「职责到点:开工列功课 / 收工写自省」
  // —— 成员页是内部视图,待办名必须逐条有中文读法,否则显示英文)。
  // 2026-11-29(交付物放到飞书,041):204 → 214(+10,新待办名「把文档交付物放到飞书」)。
  "components/members/activity.ts": 223,
  // 「此刻状态」三态行(读不到 ≠ 空闲;没拿到 ≠ 读不到)—— 板与面板共用一份。
  "components/members/TurnStatus.tsx": 46,
  // 全员并发板的卡面(谁在跑/手上活/欠什么/实时行;悬停只有角标口径)。
  "components/members/MemberCard.tsx": 103,
  // 2026-11-17(S-F):358 → 364(+6,分段控件的三个标签「画像/碎片/语料」——
  // 三段收成分段控件后,标签是新 UI 的必需字;总量靠 S-A/S-C 的删减净下降)。
  // 2026-12-07(企业级打磨 · 基础规矩):352 → 357(+5)—— 无障碍标签「记忆的三段」。
  "features/memory/MemoryPage.tsx": 418,
  // routes/ProjectDetail.tsx(666)于 2026-12-05(领域模型重构批 1)拆成
  // features/projects/ProjectOverview.tsx + ProjectRecords.tsx(见那一节)。
  // 2026-11-17(S-D):1527 → 1535(+8,视图切换的三个标签「推进/依赖/工件关系」——
  // 三图收成一画布后,切换标签是新 UI 的必需字;叠放的段落标题随之消失)。
  // 2026-11-17(R-C/R-D):1535 → 1262(默认依赖 DAG;TimelineLegend/WorkDagLegend
  // 静态图例退场,运行态说明名称式;DAG 节点增「待质检」标记)
  // 2026-11-20(v5 Wave B):1262 → 1209 —— 文本正文搬到 ArtifactTextBody
  // (markdown 化,流内展开共用)。
  // 2026-12-05(领域模型重构批 1):1235 → 1214(−21)—— 成为项目详情的「工作项」分段:
  // 页标题与范围下拉(「项目」+ 选项文案)退场,项目从地址来。
  // 2026-12-07(评审):1214 → 1222(+8)—— 工作项面板里那枚裁决标签在已收口的项目上不再说
  // 「等你验收」,改陈述事实并带一句悬停(+13);「详情」的悬停从接口说明
  // (「按 id 拉 GET /api/artifacts/:id…」)换成一句人话(−5)。
  // 2026-12-07(企业级打磨 · 基础规矩):1223 → 1229(+6)—— 无障碍标签「工作项的视图」。
  "features/works/WorksSection.tsx": 1247,
  // routes/Deliverables.tsx(0)于 2026-12-05(领域模型重构批 1)删除:交付物成为项目详情的
  // 一个分段,分段入口(DeliverablesSection)在 features/deliverables/DeliverableBoard.tsx。
  // 2026-12-05(业务经理那条流,批 1.2):111 → 134(+23,只有一句 —— 回执超时那句
  // 「没收到送达回执,这句话可能没发出去 —— 确认后可以再发。」:乐观上屏的那一句
  // 等不到回显时必须如实说,否则它一直挂在流里冒充「已经发出去了」;
  // 回归 tests/web/bm-stream.test.ts)。
  // ── 2026-12-06(领域模型重构批 4):stores/chat.ts(134)拆成三域 + 跨域的 events。──
  // 对话域 171:134 里搬来的那几句(回执超时 / 连接断了没发出去)+ 新对话草稿的
  // 「第一句话还没落到对话里 —— 等一下再发。」+ 归档失败;另有约 70 字是两条**不变量
  // 报错**(事件缺 `sessionId` / 缺 `source` `trigger` 时抛给读代码的人,**不上屏** ——
  // 与批 1.2 那条同一口径:仪器数的是非注释中文,分不开这两种)。
  "stores/conversations.ts": 171,
  // 跨域的事件分派:立项之后那一句解释(「已立项「…」—— 这段对话从现在起是这个项目的
  // 对话。」/ 在别的对话里立项的「已立项「…」。」)。回归 tests/web/context-pointer-hygiene.test.ts。
  "stores/events.ts": 22,
  // 连接域 / 项目域:屏上没有字。
  "stores/connection.ts": 0,
  "stores/projects.ts": 0,
  "stores/settings.ts": 0,
};

const TOTAL_BASELINE = Object.values(BASELINE).reduce((a, b) => a + b, 0);

describe("可见文字预算:屏上的中文只许减不许增", () => {
  it("① 每个文件 ≤ 基线,总量 ≤ 13995", () => {
    const over: string[] = [];
    let total = 0;
    for (const abs of walk(WEB_SRC)) {
      const rel = abs.slice(WEB_SRC.length + 1);
      if (EXEMPT.has(rel)) continue;
      const n = cjkCount(stripComments(readFileSync(abs, "utf8")));
      total += n;
      const cap = BASELINE[rel];
      if (cap === undefined) {
        over.push(`${rel}: 基线表里没有这个文件 —— 新文件要登记进 BASELINE`);
      } else if (n > cap) {
        over.push(`${rel}: ${n} > 基线 ${cap}(+${n - cap})`);
      }
    }
    expect(over.join("\n")).toBe("");
    // 2026-11-13:9,270 → 9,346(+76,供应商切换历史折叠段;明细见 BASELINE 那条)
    // 2026-11-14:9,346 → 9,591(+245,全部来自「Harness 管理」:新页面 +139,
    // 共享 ToolSurface 把旧悬停里的路径 / allow / deny 摆上看得见的地方 +106;
    // 其余都是搬家(RoleHarness −719 在四个新文件里原样记账),明细见 BASELINE)
    // 2026-11-17(v3 波):9,704 → 10,011 → **9,425(文案裁决:界面只留功能名称)** ——
    // 空态名称化(23 处)、卡片脚注判据句退场(「这里点了才算数」「答案会落成」
    // 「每项完成后…」「确认之前不派工」)、channelNoteText 名称+计数化、
    // CodeService 五条 hint 名称式。
    // ⚠️ v3 §1.6 的 ≤7,500 目标**仍未达标**(差 1,925)—— 剩余大头是记录卡内的
    // why/行动行(组织推进的呈现判据,2026-10-07 兜底裁决的呈现面)与 CodeService
    // 技术事实;再压需要逐条裁决,留作下一波。
    // 2026-11-22(multica 借鉴批次):9,425 → 9,609(+184:成员页「他做了什么」+107、
    // 对话页排队提示行 +19、计划卡/工作项页验收判据逐条 +28、ChatSurface/Members
    // 接线小幅 +30;每一段都有对应回归文件,不是顺手堆的说明字)。
    // 2026-11-22(工件序列「在跑」标记):9,609 → 9,669(+60,全部在
    // ArtifactFlow:「在跑」二字 + 两条悬停判据,措辞与工作项页 DAG 同源)。
    // 2026-11-25(轨迹逐条落库):9,669 → 9,701(+32,全部在 AgentTurnLog:
    // 未收口回合的标记与说明行;明细见 BASELINE 那条)。
    // 2026-11-25(补话):9,701 → 9,753(+52:ChatComposer +13、ChatSurface +39 ——
    // 回答期间输入框可发之后,状态行 / 占位 / 提示行三处新文字;明细见 BASELINE 那两条)。
    // 2026-11-27(职责,039):9,753 → 9,767(+14:成员页的待办名「职责到点:开工列功课 /
    // 收工写自省」)→ 10,017(+250:设置页「职责」那一段 143 + 它的判据里的屏上话 105 +
    // 左栏「职责」标记 2)。这是新功能的全部界面文字,不是放水:那一段没有悬停、没有解释段。
    // 2026-11-28(自己的仓库与经验库,040):10,017 → 10,218(+201:OwnKitSection +193 ——
    // 折叠块的全部界面文字;RoleHarness 的折叠块标题 +8,仍在它自己的基线内)。没有悬停。
    // 2026-11-29(交付物放到飞书,041):10,218 → 10,631(+413:新的「交付物」页 204 + 设置页
    // 「飞书」一节 163 + 共用判据里的五步名字 34 + 路由壳 0;另有七处小幅 +12:左栏
    // 「交付物」标签与「待验收」徽标、验收行的「在飞书打开」、抽屉的「飞书文档」一格、
    // 成员页的新待办名;ArtifactFlow −16 与 dashboard −2 是同一件事的减法)。这是新功能的
    // 全部界面文字,不是放水:没有悬停,每一句都对着一个用户要看的数或要做的动作。
    // 2026-12-04(按角色配模型):10,651 → 10,672(+21,全部在设置页「各角色用哪个模型」
    // 那一段 —— 见 BASELINE 里 SettingsPanel 那条)。
    // 2026-12-04(成本观测面加「谁用哪个模型」):10,672 → 10,686(+14:折叠摘要里的
    // 「哪个模型」5 + 那一格的标题 6 + 「未知」2 + 零头;ProjectDetail 仍在它自己的
    // 基线 678 之内 —— 实际 670)。
    // 2026-12-05(业务经理那条流,批 1.2 · store):10,686 → 10,709(+23,只有回执超时那一句;
    // 明细见 BASELINE 里 stores/chat.ts 那条)。
    // 2026-12-05(业务经理那条流,批 1.2 · 界面):10,709 → 10,645(−64)—— 左栏收成
    // 一份项目列表(−138)抵掉对话页跨项目的新文字(ChatSurface +25、MessageList +39、
    // 判据层 8、导航 +2、dashboard +4),项目页的入口链接也短了 12。逐文件明细见 BASELINE。
    // 2026-12-05(领域模型重构批 1):10,645 → 10,747(+102)—— 用户原话「项目是有列表的,
    // 项目详情展开才会看到各个工件 交付物啥的」。**新增的一屏**是列表页与详情外壳
    // (93 + 36 + 15 + 六个分段名 14 = 158:每行是名字 / 徽标 / 目标摘要 / 计数,没有解释段);
    // 四个分段因去掉各自的页标题与范围下拉共 −79(工作项 −21、工件 −21、交付物 −20、
    // 成员 −12、导航 −5),原项目页拆成概览 / 记录 +6(成本详单自立标题)。
    // 回归 tests/web/app-route.test.ts(地址)、project-dashboard(仪表盘)、
    // deliverables-page(徽标的三处落点)。
    // 2026-12-06(领域模型重构批 4):10,747 → 10,833(+86)—— 用户原话「业务经理需要有
    // 对话历史」。**新增的一屏**是左栏的对话列表(ConversationRail +120:新对话、分组名、
    // 未读点、等你 N、归档;没有解释段)+ 它的判据里的屏上字(分组名与相对时间 +33);
    // store 拆三域 +59(新对话草稿「等一下再发」、立项之后那句解释,其余是搬来的;明细见
    // BASELINE);对话页收成单条对话 −95(「发给」下拉与四种占位退场)、左栏 −23、
    // 跨项目流的兜底 −8。回归 tests/web/bm-page.test.ts、conversation-rail.test.ts。
    // 同日走查:10,833 → 10,838(+5)—— 页头兜底「对话读不到」(见 `entities/conversations.ts`)。
    // 2026-12-07(评审):10,838 → 10,887(+49)—— 三处**如实说**:设置页工作目录的重启提示(+31)、
    // 工作项面板在已收口项目上不再说「等你验收」(+8);交付物页 −8 / 判据层 +8 是同一句搬家;
    // 成本详单的标题与空态写明窗口(+10)。
    // 2026-12-07(企业级打磨 · 词汇):10,887 → 10,862(−25)—— 同一个东西只用一个名字
    // (收口 → 结项、环节 → 工作项、等你验收 → 待你验收、harness → 角色配置),行话换成普通话。
    // 20 个文件变短共 −117;11 个文件变长共 +38(「harness 视图」「兜底每 10s」这类
    // 英文 / 缩写换成了中文词),两个方向都记进 BASELINE —— 回归 tests/web/ui-vocabulary.test.ts。
    // 2026-12-07(企业级打磨 · 基础规矩):10,862 → 11,043(+181)—— 四处分段控件各多一个无障碍
    // 标签(「交付物的筛选」等,+24);`lib/vocab.ts` +157 是界面词表哨兵的规则表(见那一节)。
    // 屏上的字一个没加 —— 回归 tests/web/ui-floor.test.ts。
    // 2026-12-07(企业级打磨 P2 · 读面如实 + 空态 / 错误态):11,043 → 11,324(+281)—— 都是**新 UI 的必需字**:
    // 空态说清「是什么 / 以后怎么才会有」并给动作(记忆页 +61、工作项 +18、项目列表 +13、成员 +5);
    // 错误条把供应商故障拆成「一句话 / 下一步 / 原文折叠」(`entities/errorDisplay.ts` 116 + `ErrorNotice.tsx` 4);
    // 首启两屏 59(从 App.tsx 搬来,App −18);词表多一条「空态的说法」(+24)。
    // 同批变短的:项目「记录」的空态 −3。
    // 同批走查补的:11,324 → 11,329(+5)—— 「文件系统」读不到时拆成两行(界面的字说清是什么情况,
    // 服务端原话只说哪个文件夹、系统怎么说;原先是一句里套三个引号、再接一段带 `**` 的原话)。
    // 同批:11,329 → 11,325(−4)—— 用量那两处的「还没有读到用量。」改成「读不到用量。」(它是「读不到」,不是「还没读」)。
    // 2026-12-07(企业级打磨 P3 · 关于页与「?」弹层):11,325 → 13,683(+2,358)—— **上屏的字没有变多,是开始计数了**:
    // `lib/glossary.ts` 1,965 与 `features/about/AboutPage.tsx` 380 此前在豁免清单里(「那是出处与判据」),
    // 而它们一直整页上屏;词语表重写成「哪个词 / 一句话 / 多说一句」、关于页重写成使用指南之后取消豁免。
    // 真机走查里关于页的可见字数 6,690 → 约 2,400。另:`Help.tsx` −7(两栏退场)、`localInfo.ts` +16(本机信息)、
    // `DataState.tsx` +2(「重试」入口收进底座)。
    // 2026-12-07(企业级打磨 P4 · 设置页分段 + 没保存的修改):13,683 → 13,995(+312)—— 逐项是:
    // 设置页 424 → 612(+188:英文标签换成中文才计入 + 保存条 / 离开守卫 / 重置的新句子;**一屏只面对一段**:
    // 真机走查里设置页可见字数原先一整页 342,现在模型 113 / 职责 39 / 飞书 121 / 通用 138 ——
    // 四段合计 411,多出的 69 里 40 是每段各带一遍的页头与分段名(每段量过都是 10 字),其余是这一批
    // 新写的句子(「重置」标题下那一句、模型行上的「思考:…」等)),`lib/glossary.ts` +124(三条新词:
    // 模型服务 / 思考深度 / 重置),其余文件 ±0。新句子每一句对着一个用户要做出的判断(存不存 / 走不走 /
    // 清不清),没有解释段。
    expect(total).toBeLessThanOrEqual(13995);
  });

  it("② 基线表覆盖所有文件(不许有文件悄悄逃出仪器)", () => {
    const walked = walk(WEB_SRC)
      .map((abs) => abs.slice(WEB_SRC.length + 1))
      .filter((rel) => !EXEMPT.has(rel))
      .sort();
    const registered = Object.keys(BASELINE).sort();
    expect(registered).toEqual(walked);
  });

  it("③ 自检:计数器对已知样本必须命中(否则 ① 是假绿)", () => {
    expect(cjkCount(stripComments("const a = 1; // 注释不算"))).toBe(0);
    expect(cjkCount(stripComments("return <p>这一句在屏上</p>;"))).toBe(6);
    expect(cjkCount(stripComments("/* 块注释也不算 */ const b = \"屏上\";"))).toBe(2);
  });

  it("④ 自检:豁免是真的豁免(改了豁免清单要过这两条)", () => {
    expect(EXEMPT.size).toBe(0);
    // 曾经豁免的两个文件现在真的在计数(基线表里有它们的条目,文件也还在)。
    expect(EXEMPT.has("lib/glossary.ts")).toBe(false);
    expect(EXEMPT.has("features/about/AboutPage.tsx")).toBe(false);
    expect("lib/glossary.ts" in BASELINE).toBe(true);
    expect("features/about/AboutPage.tsx" in BASELINE).toBe(true);
  });
});
