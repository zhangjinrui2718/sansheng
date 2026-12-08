# AGENTS.md — Sansheng 项目工作规范

> 本文件是每个 DSH 会话**自动注入**的工作规范 —— 读它的人会照着做。所以这里的每一条事实都必须能用一个命令验出来;不确定的宁可不写。
> 描述的是 2026-10-04 清场之后的系统。旧系统(`src/server/**`)已于批次 15 整体删除,ARCHITECTURE.md 与 PLAN.md 随后一并删除:**本文没写的旧名字一律当作不存在**,不要从历史文档里往回找。

## 项目速览

- **Sansheng(三生)** = 单用户本机常驻 Node 服务:Pi SDK 驱动**五个角色的 agent 组织**,SQLite 持久化,HTTP + WS + 托管前端。
  **2026-10-08**:执行角色按**产出形态**一分为二 —— 原来的 `worker` 改名 `research_worker`
  **研究员**(交信息:文档 / 伪代码 / 架构图 / 汇报材料),新增 `coding_worker`
  **工程师**(交能跑的东西:可独立部署到 Docker 的**代码服务**)。
  ⚠️ **运行期的中文名以 `ORG` 为准 = 业务经理 / 项目经理 / 研究员 / 工程师 / 质检**;
  设计文档(`docs/DESIGN-AGENTS.md` 等)里那两个角色写作「研究工 / 编码工」——
  那是**文档对角色轴的称呼**,不是任何界面或提示词里的字。两处都是同一对角色。
- **组织架构是一等数据**:`agents` / `projects` / `project_assignments` 在库里,**角色属性在代码里**(`ROLE_SPECS`)。制品是工件(`artifacts` 表),不是聊天记录。
- 默认 `127.0.0.1:2718`;数据目录默认 `~/.sansheng/`,可用 `--data` 或 `SANSHENG_DATA` 覆盖。
- **「此刻」的读面只有一处**:`GET /api/projects/:id/live`(`ProjectLiveView`)—— 成员页的
  「正在做什么」与工件页产出图的「在跑」标记共用它。三个来源刻意分开:宿主内存的忙闩
  (`hub.runningTurns()`,重启即清零)/ 库里的工作项与 `collectTodos` 的待办 / 落库痕迹。
  `runtime: "unavailable"` 是**读不到**,不是「空闲」—— 前端不许把它渲染成后者。
  工件页的产出图靠 `ArtifactView.workId`(migration 014 的产出边)把工件挂回环节。
- **业务经理在任何一条对话里都能办任何一个项目的事**(2026-12-06,领域模型重构批 5):对话挂的项目可空
  (批 2–4),项目内工具按**调用参数里的 `projectId`** 挂到项目上,不带就是这条对话挂的项目;两个新工具
  `conversation_list` / `conversation_read` 让它翻得到自己与甲方的历史。⚠️ 只对业务经理生效,其余四个角色
  一字没改(见下面「领域模型重构批 5」一节)。
- **导航现在是左栏 3 项**:**业务经理**(2026-12-05 起改名,原「对话」—— 2026-12-06 领域模型重构批 4 起那一页是
  **对话历史 + 单条对话**:左栏是对话列表,主区是选中的那一条,见下面「领域模型重构批 4」一节;12-05 到 12-06
  之间那一版「一条跨项目的对话 + 左栏项目列表」是过渡形态,记在「业务经理跨项目对话 + 项目列表」一节)/
  **项目** / 记忆。**项目是「列表 → 点开看详情」**(2026-12-05,领域模型重构批 1,见下面
  「项目 = 列表 + 详情」一节):`#/projects` 是列表;`#/projects?project=X&section=…` 是某个项目
  详情里的一个分段(概览 / 工作项 / 工件 / 交付物 / 成员 / 记录)—— 它们都是**分段**,不再各占一级导航。
  **左栏 5 项是 2026-11-29 到 2026-12-05 之间的形态**(2026-11-29 加「交付物」:用户原话
  「让我验收的东西,我都找不到在哪里……应该有一个专门的页面来展示项目交付物」;它的落点现在是三处:
  项目列表每一行与左栏项目行上的「待验收 N」徽标、详情页「交付物」页签上的计数,分段本身仍是
  交付物的唯一清单 `web/src/features/deliverables/DeliverableBoard.tsx`,判据在
  `web/src/entities/deliverables.ts`)。旧地址 `#/project` `#/works` `#/artifacts` `#/deliverables`
  `#/members` 由 `web/src/app/router.ts` 的 `LEGACY_ROUTES` **重定向**到对应分段(带着项目与选中态),
  `tests/web/app-route.test.ts` 钉住;`tests/web/about-page.test.ts` 现在钉住「恒 3 项」。
  设置退为顶栏图标,关于在顶栏的 `?`;harness 的路由保留作深链过程视图,
  不占一级导航。⚠️ 下面这句「6 个 tab」是 2026-10 的旧形态,`TopBar.tsx` 里已经没有 `TABS`
  (2026-11-28 核对时改准)。此前的收编史:
  **「工件」并入「工作项」**(`web/src/features/works/WorksSection.tsx` —— 2026-12-07 从 `routes/` 搬进
  `features/`,2026-10-06)与
  **「Harness」并入「成员」**(`web/src/components/members/RoleHarness.tsx`,同日)。
  **「待办」页签也已删除**(2026-10-06):它是**唯一需要甲方动手**的数据,而甲方 90% 的时间在
  「对话」页 —— 现在长在对话页右下角(`web/src/components/client/ClientQuestionDock.tsx`)。
  ⚠️ **上面这个落点与下面「四类卡进对话流」那一段描述的是 v5 形态**(2026-12-05 核对:
  `web/src/components/client/` 目录已不存在)。前端 V2 重做之后,未完结的表态长在对话页
  输入区**上方的行动区**(`web/src/features/chat/ActionRail.tsx`),完结的仍在流里塌缩成一行事实;
  现行设计书是 `docs/DESIGN-FRONTEND-V2.md`,判据仍在 `web/src/entities/streamCards.ts`。
  下面几段的**判据思想**(锚定时刻 / 完结塌缩 / 空栏与读不到)仍然成立,**文件路径与「长在哪」
  以那一节与设计书为准。
  **「等你表态」四类卡已全部进对话流**(2026-11-20 v5,用户裁决「待答和验收的
  交互都放在聊天框里面」;**取代** 2026-11-17 的右栏收件箱 R-A 与
  `PlanConfirmCard:6-13` 的旧推理「提问是状态不是消息」—— 新形态 = **锚定时刻 +
  完结塌缩成一行事实**,历史不删除也不再冒充待办):
  提问 / 收口提议 / 验收 / 计划确认四类卡由 `web/src/lib/streamCards.ts`
  (纯函数判据层)按锚定时刻归并进**主对话线**(`mergeStream`,卡只在
  `kind='main'` 渲染;接待无卡),渲染层 `components/chat/StreamCards.tsx`
  复用三份既有卡身。塌缩事实来源 = 三个新读面:`ClientQuestionList.answered`
  (含 `consumedAt`,「整理中 / 已落 decision 工件」两态)、
  `ProjectDetail.recentDeliveryVerdicts`(每份交付物最新裁决)、
  `WorkView.confirmedAt`(计划确认批次)。**右栏
  (`ChatRightRail.tsx` + `Inbox.tsx`)已删除,工作台恒两栏**;
  取数实例(详情 + 提问台账 + 工作项)的唯一落点搬进 `ChatSurface.tsx`
  (「`useProjectDetail(` 只出现一次」哨兵随之迁到
  `tests/web/project-dashboard.test.ts`);已收口项目的提问仍只数不渲染,
  计数落点回到项目页「待你回答」(`client-question.closed` 词汇条的新读者)。
  回归:`tests/web/stream-cards.test.ts` + 变异 `.probe/mutation-stream-cards.py`
  (5 条实测变红)。
  **历史沿革**(已被上面取代,判据思想的来源):2026-11-17 v3 减法 S-A 的右栏
  两块(`ChatRightRail` + `Inbox` 融合队列)——「空栏整栏隐藏」「两块共用取数
  实例」两条纪律被流内卡继承(数据没到终值不发卡,读失败由流尾一行如实说)。
  ⚠️ **空栏判据 = 两块都拿到终值且都空**(详情加载完、无错、`awaitingAcceptance` 空;
  提问按项目过滤后为 0 且已收口计数也为 0)⇒ 整栏 `return null`;
  **加载中 / 读失败不许隐藏** —— 那会把「还没查过」渲染成「没有」(哨兵钉住)。
  **头部降噪(S-G)**:状态灯只在 推演中/出错 上屏(就绪/连接中/内部推进中不上屏,
  连接态在 composer 的连接行);主对话不标线名(只有交付线/自建线才标);
  左栏项目行 = 名字 + 状态点 + 非零徽标,展开箭头悬停/聚焦才现形。
  **「项目此刻」一行(D2)**:对话页头部之下,谁在跑(角色·环节·时长)+ 在等你 N +
  阻塞 N,片段真地址;**零态整行不出现**;判据在 `lib/data.ts` 的 `projectNowOf`
  (读 `GET /live` 5s 慢轮询 + 左栏同一份 store.projects,零新增请求路径);
  **读不到 ⇒ 一行「此刻的状态读不到」**(2026-12-08 起;此前写「运行态读不到」),不渲染成「没人干活」。
  **「计划」卡(D3 硬档,migration 033)**:项目经理拆解出的工作项 `confirmed_at`
  为 NULL —— 派工门(`checkRunnable` + `myOpenWorks`)拒绝它们,**确认之前一个
  token 都不花**;甲方在对话页「计划」卡点「确认开工」→
  `POST /api/projects/:id/works/confirm` → 排空器下一次兜底轮询接手。
  开关判据 = 服务端计数 `counts.unconfirmedWorks`。
  ⚠️ **职责的工作间是唯一的例外**(039,2026-11-27):职责项目里建出来的工作项**直接是
  已确认**(`work_create` 写 `confirmed_at`)—— 甲方在设置页设下一条职责,就是预先授权
  这个范围内的活自动开工。普通项目里这道硬档一个字没动;见下面「职责」一节。
  **(v5 起「计划」卡长在对话流里**,头部 band 挂载点退场;锚 = 最新一条未确认
  工作项的 createdAt,确认后塌缩成「已确认开工 · N 条」—— 按 `confirmedAt`
  批次锚定,见 `streamCards.ts`)。
  **收口提议(D6 硬档,migration 034)**:`ask_client(intent:"close")` 免判据锚点
  (收口提议锚的是「做成了什么」);甲方在收口提议卡点「同意收口」→
  `POST /api/projects/:id/close/consent` 写 `projects.close_consented_at` 并把提议
  答复成 decision 工件;`project_close(outcome:"done")` **未同意一律拒收**
  (拒绝文案即流程指引;abandoned 照旧不拦)。**v5 起这张卡同样长在对话流里**
  (与普通提问同为 `question` 卡,渲染层按 `intent` 分叉)。
  **顶栏 Σ(F1)**:`usage_recorded` 事件此前无读者(N2)—— 现在 store 累积
  「本次连接以来」的合计(权威值在项目页成本段;事件会丢,库不会)。
  **左栏状态分组(D1)**:在等你 → 在跑 → 停着 → 进行中 → 已收口(空组不渲染);
  「在跑」= `runningTurns`(宿主忙闩聚合,`GET /api/projects` 带出;live 未装配时
  字段不出现,**不是 0**);「停着」= `counts.failedWorks`;「在等你」= 待答+待验收。
  **质检状态上屏(D7)**:`WorkView.reviewState`(works.review_state 原样透出)——
  环节面板事实条只在 **待质检**(pending)时多一格,none/done 是常态不上屏。
  **「已答复 · 业务经理整理中」(F3)**:`GET /api/client-questions` 增
  `answeredUnconsumed`(按项目;谓词与 `resume_client` 同源)—— 答完到
  `consumed_at` 之间的窗口此前不可见。
  **「记忆」页三段收成**分段控件**(S-F,2026-11-17)**:画像 / 碎片 / 语料,一次看一段;
  三段仍是两套东西:用户画像 / 记忆碎片(关于**用户**,模型写、会淡忘)+
  **知识语料**(关于**项目 / 组织**,平台索引、agent 只读 —— 见下「知识语料」一节);
  量的计数在页头 StatStrip **常显**。
  ⚠️ **2026-12-05 起「工作项」是项目详情的一个分段**(`WorksSection`,地址
  `#/projects?project=X&section=works&work=…`;项目从地址来,页面不读 store 的「当前项目」)——
  下面几段的判据不变,「长在哪」与地址形状以「项目 = 列表 + 详情」一节为准。
  **工作项页 = 一个画布 + 视图切换**(S-D,2026-11-17;取代 2026-10-07 的叠放顺序裁决
  「依赖关系图→推进图→选中环节、前者不折叠」—— **切换是替换,不是叠放**,
  默认视图 = **依赖**(IA v4 R-C,2026-11-17「用户要看的是活的结构,不是时间流水」;
  判据 = `WORKS_VIEW_DEFAULT` 在 `features/works/WorksSection.tsx`,次序 依赖 / 推进 / 工件关系;
  `?view=` 进地址,默认值不写进地址):
  推进图是时间轴泳道(`web/src/lib/timeline.ts`,纯函数:x = 时间,一条工作项一道、一种工件
  kind 一道;点绿色条 ⇒ 下面显示那条工作项挂着的工件),依赖图是分层 DAG
  (`web/src/lib/workGraph.ts`),工件关系图在「工件关系」视图。
  (成员同样是项目详情的一个分段:`MembersSection`,`…&section=members&member=…`。)
  **成员页 = 全员并发板**(2026-11-20 v5,用户裁决「成员是可以并发的吧,重新设计
  展示方式」;**取代** 2026-10-06 的「一行页签 + 一次只渲染一个面板」—— 那是防杂乱
  设计,与「并发可见」相反;忙闩键 = `(项目, agent)`,用户回合 ∥ 内部推进真的同时跑):
  每成员一张卡、**同屏常渲染**(`components/members/MemberCard.tsx` 的
  `MemberBoard`;**2026-12-08 企业级打磨 P7 起卡 = 角色名 + 角标 + 状态行 + 一行话**(`memberLine`:
  正在写 / 在做 / 停住了 / 接下来,只挑一件说;已结项的项目换成「参与几条工作项 · 产出几件工件」,没有「此刻」),
  **五个人排成一行**(排布跟容器宽度走,不猜窗口;按组织里的上下先后排),点卡按 `?member=` 在板**之下**
  展开完整面板(`MemberPane` 原样保留;「一次只渲染一个**面板**」的判据由它继续承担;
  **进来时不替用户展开第一个成员** —— 选中只认地址)。
  三态判据抽到 `components/members/TurnStatus.tsx`(板卡与面板共用一份),
  活动判据(欠什么/为什么在跑/年龄/卡上那一行话)抽到 `components/members/activity.ts`。
  面板里有
  「此刻」(`GET /api/projects/:id/live`)、**「他说了什么」**(对话全文,进行中 +
  已完成;`GET /api/projects/:id/agents/:agentId/conversations`,见下专节)与他产出的工件;
  面板**之下另起一张独立的**
  「角色配置」卡片(`Section` + 常显的状态摘要行 + 默认折叠的配置)—— 提示词的
  编辑 / 恢复出厂 / 备份数都在那里,写面四条规矩与后端一致(2026-12-08 P7b 起提示词默认一行一份,
  工作台由成员页持有,换成员不丢草稿、离开会拦)。**未来角色 harness 的配置就放这张卡**。
  **甲方对话面去角色化(2026-11-20 v5)**:对话里只有「三生」一个声音 ——
  五个角色中文名不许出现在甲方对话面源码里(`components/chat|client|deliverable`
  + `HistoryRail`,哨兵 `tests/web/chat-no-persona.test.ts` + 变异脚本 `.probe/mutation-chat-no-persona.py`,
  5 条实测变红 —— 2026-12-05 实跑:路径改到 `features/chat/**`,左栏标题那条是新加的);
  **内部视图(成员页/工作项页/词汇表/关于页)保留角色名** —— 那是组织现场,不是人格泄漏。
- **平台记录的落点 = 项目页一段「平台记录」**(S-C,2026-11-17 三段合一;
  原来的「两段按主体分家」退场 —— 三类记录同源,都是 `kind='system'` 的平台消息)。
  过滤片:**需要你动作**(`orgState.ts` 的 `needsAttention` = stalled / waiting_client,
  判据一处没动)/ **记录**(其余;合规那条「记录 · 不需要你动作」红线措辞逐字保留)。
  ⚠️ **过滤只改可见性,记录一条不丢**;`liveHeadline`(组织此刻动不动)仍常显;
  glossary 的三条 `notice.*` 随段合并成一条 `notice.record`。
  **派生状态**仍在(已接回 / 会被接回 / 在等你 / 不会自愈 / 已收口 /
  读不到 ⇒ 判据在 `web/src/lib/orgState.ts`,事实来自 `GET /live` 与 `GET /messages`);
  合规类**不派生状态** —— 那个回合确实没留工作记录,平台也不替模型补,
  **任何「已解决」都是编造现场**。同批折叠:成本(汇总行常显,
  谁花的/花在哪件活收进折叠)、内部协作(**0 条整节不出现**,>0 默认折叠)、
  文件系统(Wave 8 已折叠,保持)。
  `session_messages` 里 `kind='system'` 的行**有四个生产者**,都在
  `src/platform/host/serve.ts`:`announceDrain`(停止推进,项目级)、
  `reportUnannouncedTurn`(合规告警,回合级)、
  `reportWorkspaceProblem`(**工作区告警**,项目级;首行前缀 `⚠️ 工作区`,
  只在「提交失败 / 有文件没进版本库」时发声,**同一条只播一次** —— 每回合重来一次
  会把「组织运行态」淹掉)与
  `announceProviderFailover`(**provider 降级**,项目级;首行前缀 `⚠️ 供应商`,
  2026-10-22 加 —— 见下面「provider 故障」一节),都落项目的**内部会话**,`agent_id` 为 NULL;
  分类只认**正文首行前缀**(`web/src/lib/platformNotices.ts`)。
  **对话页一个字都不留**(既不是气泡,也不再是一条「系统带」):`partitionTurns` 把它们摘成
  `notices` 计数,屏幕上只剩 `channelNoteText` 那一行「另有 N 条平台通知 —— 到「项目」页
  「组织运行态」查看」。别再把它渲染回对话页(**别再引回 `data-channel="system"`**),
  也别把「读不到」渲染成「空闲」。
- **依赖图的边方向 = 先后**(前置 → 本条;**子项 → 父项**,容器由子项推动)。这个方向是
  判据的一部分:同一对节点上两类边**方向一致**时不是环(真机那份数据就是这样),方向相反
  才是环(`mutualPairs` 会点名是哪两条边)。写反会让「交付」跑到最左、并且把一个不存在的
  环报出来(`web/src/lib/workGraph.ts` 的 `collectEdges`)。
- **三个执行角色有自己的仓库与经验库(2026-11-28,040)**:`<工作根>/roles/<角色>/` 里一个工具一个目录
  (`SKILL.md` + 可选脚本 / `mcp.json`),角色自己写、**不经放行**下一轮生效(用户裁决),人只有「停用」这一个刹车
  (成员页角色 harness 卡);经验库按角色隔离、跨项目,每轮开工前把最相关的三条旧经验摆在任务前面。
  同批关掉了 SDK 对项目目录的自动装载(`.pi/`、`AGENTS.md`):**会话里进什么只由平台决定**。
- 基线:**3650 passed / 4 failed / 201 test files**(2026-12-07 收尾批提交前实测,分支 `feat/domain-followups`,
  已快进并入 master;比批 6 多 33 条 = 5 个新测试文件 14 条 + 既有文件里补的 19 条,明细见文末「收尾批」一节。
  批 6 / 批 5 是 3617 / 4 / 196、批 4 是 3549 / 3 / 194、批 3 是 3461 / 4 / 190、批 2 是 3415 / 4 / 189、
  批 1 是 3386 / 4 / 188 —— 各批多出来的是什么,见各批一节)。4 条红里 3 条是 model-catalog(工作区里 pi-ai
  版本漂移,先于 2026-11-22 批次存在);第 4 条 —— `d1-d4-parallel-projects` 的 ③b(**全量负载下才红,
  单跑恒绿**;批 5 提交前跑的几遍全量里它都红了,而同一时段对批 4 的提交 `8e93b07` 跑的两遍全量**同样红**
  ⇒ 与这几批无关,是当时的机器负载;当场单跑 11/11 绿)—— 它是偶发,不是修好了。
- **角色中文名只有一处**:`src/platform/runtime/org.ts` 的 `ORG`(播种 / `roleDisplayName()` /
  `RoleHarnessView.displayName` / **系统提示里的「# 你的角色:X」**全走它);
  前端兜底表 `web/src/lib/vocab.ts` 的 `ROLE_LABEL` 必须逐项相同,由
  `tests/web/role-names.test.ts` 跨边界对照。**不许在任何地方再写一张名字表**
  —— 这条被违反过**三次**:harness 页写 `Worker(执行者)`、成员页写 `工程师`、
  前端兜底写 `执行者`;2026-10-08 又发现 `runtime/promptAssembly.ts` 里还藏着一张
  `ROLE_NAME`(把 `quality_reviewer` 写成**「质检审查员」**,而 `ORG` 是「质检」)
  ⇒ **已删,改成调 `roleDisplayName()`**。
  ⚠️ **那条哨兵当时是假通过**:断言写的是 `expect(brief).toContain(\`# 你的角色:${roleDisplayName(role)}\`)`,
  而 `"质检审查员"` **包含** `"质检"` —— 现在改成**逐字相等**(`toBe`),并带变异自检
  (把旧写法喂回去,它当场变红)。这是本项目第 3 类静默失败(坏掉的检查返回了看起来正常的答案)的一次复发。
- 日志只走 stdout:`~/.sansheng/logs/sansheng.log` 恒为 0 字节,别去 tail 它。

> ⚠️ **上面那条基线是收尾批的。2026-12-08 企业级打磨 P8(工作项 + 工件)提交时:3928 passed / 4 failed / 214 test files**
> (比 P7b 多 3 条,**逐文件比**出来的 —— P7b 提交 `f498b2f` 自己就是基线:
> `artifact-timeline` 32 → 33、`ui-floor` 31 → 33,其余文件条数不变;4 条红相同 —— 见文末那一节)。
> 分支 `feat/enterprise-polish`,见文末「企业级打磨」一节 —— 那一节每批会更新这个数。
> 变异脚本现在 **50 份**(P1–P6 各多一份:`mutation-ui-vocabulary.py`、`mutation-p2-read-faces.py`、
> `mutation-p3-about.py`、`mutation-p4-settings.py`、`mutation-p5-rail.py`、`mutation-p6-projects.py`;
> 「按钮只有两档」那一批多一份 `mutation-button-scale.py`;P7a 多一份 `mutation-p7-members.py`;
> P7b 多一份 `mutation-p7b-harness.py`(153 条))。

## 源码地图(`find src -name '*.ts' | wc -l` = 119 —— 2026-12-06 批 5 核对:多出来的两个是
`runtime/callProject.ts` 与 `tools/conversations.ts`;批 3 时是 117,批 2 是 115,批 1 是 114,此前写着 107)

```
src/cli/                 CLI 入口(index.ts + paths.ts)
src/platform/cli/        smoke / run 两个子命令的实现
src/platform/host/       常驻宿主:serve / scheduler / reset / notify(桌面通知,见下「桌面通知」一节)
src/platform/transport/  传输:http(API)/ hub(WS 广播)/ views / ownKitView(自己的仓库与经验库的人读面)
src/platform/runtime/    boot session turn execution assembly promptAssembly pendingWork
                         projectContext dispatcher org sdkAdapter rework
                         (rework.ts = 「退回给谁」的判据,质检返工与甲方拒收共用)
                         duty(职责的时间与判据,纯函数)/ dutyTask(职责到点的任务正文)
                         ownKitContext(每轮拼进任务的「你自己的东西」:相关经验 + 自己的仓库)
                         turnScope(一个回合的**上下文**:忙闩 / 会话池 / 在飞登记表 / 运行态读面共用的键)
                         queuedTask(「带上甲方在忙时排的话」的任务正文:排空器与宿主续跑共用一份)
                         callProject(一次工具调用挂在哪个项目:工具定义怎么包 / 解出项目 / 被拒后的下一步,纯函数)
src/platform/runtime/agentRuntime/  AgentRuntime 端口(types.ts:RuntimeSession /
                         RuntimeEvent / RuntimeSessionFactory)+ `pi/` 适配器
                         (session 工厂 / events 翻译 / toolsAdapter / mcpConfig /
                         providers)—— 换运行时 = 在这里加一个适配器目录(见下
                         「AgentRuntime 端口」一节)
src/platform/tools/      工具层:`ls *.ts` 21 个文件、**56** 个平台工具定义 + registry.ts 的 dispatch()
                         (2026-12-06 批 5 核对;此前写着 20 / 54 —— 批 5 加了 conversations.ts)
src/platform/mcp/        MCP:server 目录 / secret 存储 / 角色授权 / 求解 / pi 配置转换(见下「MCP」一节)
src/platform/codeservice/ 代码服务:port.ts(端口)+ git.ts(真实现,盘上核对仓库)
src/platform/feishu/     飞书文档:port.ts(端口)/ larkCli.ts(进程层)/ docs.ts(真实现:导入·读回核对·健康退避)/
                         markdown.ts(拆表与结尾指纹 —— 见下「交付物放到飞书」一节)
src/platform/harness/    授权:capability(能力↔工具表)/ authorize(三道门)/ toolSet(L2 集合文件读盘)/ write(提示词写盘)
                         ownTools(自己的仓库:扫描与校验,「仓库就是真相」)

src/platform/identity/   角色:role.ts 的 ROLE_SPECS
src/platform/storage/    db.ts + repo/(`ls *.ts` 23 个文件,含 index.ts;knowledge.ts / deliveryVerdicts.ts / duties.ts /
                         agentNotes.ts 经验库 / agentTools.ts 自己的工具的停用记录 /
                         conversations.ts 对话这一层:列表 / 新开 / 标已读 / 归档 / 立项转换 —— 043)
src/platform/infra/      keyring / settings / settingsApply / providers / migrations
src/platform/memory/     MemoryPort 端口 + sqlite 实现(**关于用户**,会淡忘)
src/platform/knowledge/  知识语料:切块 / 索引器 / 现读(**关于项目**,只读;见下)
src/platform/workspace/  工作区:root(项目根 + 角色自己的仓库根)/ git(提交·读·show)/ scan(目录观测面)/ port
src/platform/client/     ClientChannel 端口
shared/types/            跨端协议类型(platform.ts / settings.ts)
```

工具表合计 **63 个工具 = 56 平台 + 7 SDK 内置**,能力 **45** 条(2026-12-06 批 5 实测)—— 这几个数字由 `check:design`
(能力/工具)与 `tests/platform/client.test.ts` 的哨兵(已实现工具数)每次核对。

> **不要按「单向分层」的假设推理依赖方向。** 实测 `identity ↔ harness` 之间有**值级 import 环**(`src/platform/identity/role.ts` 从 `src/platform/harness/capability.ts` 取能力表,`src/platform/harness/authorize.ts` 从 `src/platform/identity/role.ts` 取 `ROLE_SPECS`),`transport` 也会向上引 `host`。这是现状,不代表可以随手加新的反向依赖。

## 改什么之前先读哪份文档

| 要改的东西 | 先读 |
|---|---|
| 结构、能力模型、授权、存储、运行时拓扑 | `docs/DESIGN-PLATFORM.md` |
| 五个角色的职责 / ceiling / 出厂集合 / 提示词单元 | `docs/DESIGN-AGENTS.md` |
| 会话在哪建、平台工具怎么变成 SDK 的 customTools | `docs/ADR-001-harness-wiring.md` |
| 当前进度与批次 | 本文件里按日期记的各批次章节 + `git log`。`HANDOFF.md` **自 W19(2026-10-08)之后没有再更新**(最后一次改动是 2026-10-07 的提交 `c769fd1`),只在开头留了一段指向这里 —— 别把它当现状 |

`docs/AGENT-AUDIT-2026-10-03.md` 是逐角色职能核查报告(旧结构,但角色职责部分仍有效)。

> 三份设计文档**有已知的与代码不符处**(例如 §8.1 的表名仍写成 `fragments`/`user_profile`)。**以代码为准,文档是意图**;改到相关结构时顺手把不符处改掉 —— 批次 19 顺手修掉了 §7.1 的 `RoleSpec` 形状(它写了一个代码里不存在的 `factorySet` 字段)与 §7.4 的闭合注册表名(`PROMPT_UNIT_IDS` / `TOOL_ROLES` → 实际的 `promptUnitIds()` / `PROJECT_ROLES`)。

## 五个角色

`PROJECT_ROLES` = `business_manager` / `project_manager` / `research_worker` / `coding_worker` / `quality_reviewer`。

- **只有 business_manager 是甲方接口**(`clientFacing: true`)。这是「甲方只与业务经理交互」的机器表达,是**代码内常量** —— 不入库,所以不存在被数据篡改的路径。
- 完整规格在 `src/platform/identity/role.ts` 的 `ROLE_SPECS`:`ceiling`(架构上界)/ `writeKinds` / `promptUnits` / `boundaryDeny`(**仅供 UI 展示,不参与授权判定**)。
- 出厂工具集**不另存名单**,由 `ceiling` 推导(`factoryToolset`)。增删角色 = 改联合 + `ROLE_SPECS`,一次显式代码评审。

### 两个执行角色(2026-10-08 拆分)

| 角色 | 交什么 | 交付物类型 | ceiling 的差别 |
|---|---|---|---|
| `research_worker` 研究员 | **信息**:技术方案 / 架构图 / 伪代码 / 调研结论 / 汇报材料 | `html_report` | 有 `code.read` + `code.exec`,**没有 `code.write`** |
| `coding_worker` 工程师 | **能跑的东西**:可独立部署到 Docker 的**代码服务**(git 仓库) | `code_service` | 三个都有(唯一差别就是 `code.write`) |

> ⚠️ **界面 / 提示词里的名字是「研究员 / 工程师」**(`ORG` 是唯一来源,见上)。
> 设计文档里写「研究工 / 编码工」—— 同一个角色轴的另一种读法,**不要**拿它去改代码里的名字。

> ⚠️ **`worker` 这个字符串在活代码与库里都不再存在**(026 把存量行改成 `research_worker`)。
> 唯一的痕迹是**历史迁移** `migrations/007_platform_core.sql` 的 CHECK(它给全新库建表,
> 026 紧接着重建掉)与几个 `tests/web/*` 夹具 —— 那些是历史,不是活代码。
> **判断「谁能执行工作项」只有一处判据**:`identity/role.ts` 的 `EXECUTOR_ROLES` + `isExecutorRole()`。
> 消费者**七个文件**(实测 `grep -rln 'isExecutorRole\|EXECUTOR_ROLES' src/`):
> `identity/role.ts`(定义)、`harness/authorize.ts`、`runtime/execution.ts` 的 `checkRunnable`、
> `runtime/pendingWork.ts` 的 `canExecuteWork`、`runtime/dispatcher.ts` 的
> `execute_assigned_work` / `fix_stranded_assignment`、`runtime/org.ts`、`tools/project.ts`。
> 七处必须用同一个答案 —— **别再写死一个角色名**:
> 硬编码 `role === "worker"` 在角色集变化时不会报错,只会让新角色**静默不工作**
> (「编码工怎么派都派不出去」)。
>
> ⚠️ **`deliverable` 这个 kind 从 2026-10-08 起三个角色都持有**(pm + 两个执行角色)。
> 理由:一份报告是研究工写出来的,一个代码服务是编码工做出来的 —— 执行者自己就是产出它的人。
> 质检仍然只能写 `review_finding`。

### 新增角色之后必须做的一件事:把组织补进**已存在的项目**

`ensureOrg` 管「组织里有哪几个人」,`ensureProjectOrg` 管「谁在哪个项目里」——**两张表**。
后者此前只在**立项那一刻**跑,于是新增一个角色对存量项目是**结构性不发生**的:
`cw` 建得出来,但不是任何已存在项目的成员 ⇒ `buildToolContext` 回 `agent_not_assigned`
⇒ 会话建不出来 ⇒ **它永远不会被派活**,而成员页只显示「这个项目里有谁」(少的那个只是不出现)。
⇒ `host/serve.ts` 启动时调 `syncOrgForExistingProjects(db, now())`。

⚠️ **它只补「一行都没有」的人,不复活被移出的成员** —— 否则「用户把某人移出项目」
这个动作会在下次启动时被静静撤销。回归:`tests/platform/org-sync.test.ts`(两个方向都有判据)。

⚠️ **`ensureOrg` 现在也校准 `display_name`**:`ORG` 是中文名的唯一来源,而库里那一行
此前只写一次、永不跟改 —— 026 把 `wk` 改成研究工之后,库里的名字还停在「工程师」,
与 `ORG` / 前端兜底表**当场漂开而没有任何检查会红**。

## 核心机制:三道门,只减不增

工具 = **能力 × 作用域**。判定分两个阶段,因为输入不同:

- **求解期** `solveToolset(agent, project, userToolSet?)`:ceiling 门 + scope 门 → 有效工具面。越权项落到 `blockedByCeiling` / `blockedByScope`,**必须对用户可见**(fail-closed + 可见性)。
- **调用期** `authorizeCall(...)`:`kind`(写哪种记录)与 `target`(问谁)都是**调用参数**,求解期根本不知道 —— 把它们塞进求解期会得到一个「假装校验过了」的假门。

> **粒度是工具级,不是能力级。** `blackboard.read` 展开成 `board_list` + `board_read`;按能力授权会让「只想看列表」连带拿到「按 id 读任意工件正文」。

真正拦住一次非法调用的还有 `src/platform/tools/registry.ts` 的 `dispatch()`:工具存在吗 → 角色的 ceiling 给过吗(**再判一次**,因为会话可能是旧配置下建的)→ 调用期门 → 执行。

> ⚠️ **2026-12-06(领域模型重构批 5)起,对业务经理「作用域」多一个来源**:调用参数里的 `projectId` 优先,
> 其次这条对话挂的项目 —— 求解期的规则 0 对它不收窄,调用期按解出来的那个项目把 scope 门**再过一遍**
> (`runtime/callProject.ts` + `harness/authorize.ts` 的 `scopeGateAtCall`)。其余四个角色一字没改。
> 见下面「领域模型重构批 5」一节。

> **L2 集合文件现在真的有读者了(批次 19 接线)。** `bootPlatform` 把 `toolSetFor` 交给 `RuntimeDeps`,读盘在 `src/platform/harness/toolSet.ts`:`<dataDir>/harness/tools/{role}.json` 的 `allow` 在上界内**收窄**工具面,`deny` 优先。它**突破不了** `ROLE_SPECS` 的 `ceiling` —— 要放开上界仍然只能改代码。
>
> 坏文件**不会**被当成空 allowlist(那等于悄悄收回全部权限),而是退化成出厂行为(按 ceiling 全集)+ 在 `GET /api/harness` 与启动日志里如实报出。可见性的落点:`RoleHarnessView.toolSet`(`state` / `removedByToolSet` / `problem`)。

## 排空器:谁被唤醒(批次 21 重构,取代批次 20 的有状态级联)

**四个角色此前只有两个驱动者**:`host/serve.ts` 跑业务经理(用户消息触发)、`cli/run.ts` 跑 worker(手工 CLI)。`project_manager` 与 `quality_reviewer` **从来没有被叫醒过** —— 立项之后 `projects=1, works=0`,组织不动。

批次 20 用一个**有状态级联**补上了这件事(真机跑通),代价是六个补丁 —— 根因只有一个:把「刚才发生了什么」放在了内存里。批次 21 改成**无状态排空器**:

```
判定   collectTodos(db, projectId, now) → 可执行的待办清单    ← 唯一一处「下一步该谁跑」,纯查询
排空   drainProject(deps)             → 查到就跑到没有为止(硬上界 maxRounds)
触发   ① 事件 nudge(状态迁移后)  ② fixed-delay 定时器(默认 10s,兜底)
       两者都**不携带任何状态**,只说「现在去查一下」
```

**最关键的一条:事件只是 nudge,判定永远重新查库。** 不许有任何「刚才发生了什么」的内存传递 —— 那正是六个补丁的来源。

| 角色 | 待办判据 | 判据从哪来 |
|---|---|---|
| `business_manager` | 有人问它 / **有下游结果还没向甲方交代**(**且过了合并窗口**:攒够 N 条或最老的一条等到 T;失败与高危阻塞**绕过**窗口) / **甲方答复到了还没处置**(`resume_client`) / **有定稿交付物还没交付**(`handover`) / **这个项目没有一件没做完的事了,且甲方全部验收过**(`close_project`,029) | 库里的 `open` ask + **`dispatch_events`(outbox)里未消费的行** + `client_questions.consumed_at` + `project_sessions.deliverable_artifact_id` + **`delivery_verdicts`(甲方裁决)** + `projects.status` |
| `project_manager` | 有人问它 / 有变更待评 / **项目零工作项** / **有工作项被派给了非执行角色** / **有工作项停在 `failed`** → 重新划范围(`recover_failed_work`) | `pendingWork.ts` + `works` + `works.status='failed'` |
| `research_worker` / `coding_worker` | **分派给它、前置已满足、还没终态**的工作项 | `pendingWork.ts` 的 `myOpenWorks` |
| **产出的作者**(执行角色或 PM) | **质检判了不通过**(`rework`)/ **甲方拒收了一份交付物**(`rework_rejected`,029)—— 目的地都是**产出的作者**,没有作者退 PM,第 3 轮起换人 | `review_verdicts` / `delivery_verdicts` |
| `quality_reviewer` | 有人问它 / 有变更待评 / **有做完但没审的产出** | `works.status='done' AND review_state='pending'` |
| `business_manager`(**职责到点**,039) | **到点开工**(先列功课再派活)/ **活落定了收工写自省**(同一职责同时只有一轮) | `duties.status` + `next_due_at`、`duty_runs` 里有没有未收工的一轮;判据本体是 `runtime/duty.ts` 的 `dueDutyPhase`。⚠️ 到顶**不换手给项目经理**(他手里没有职责的工具),由宿主的熔断扫描处置 —— 见「职责」一节 |

> ✅ **「等待审查」现在是库里的真状态**(`works.review_state = none | pending | done`,migration 013)。迁入 `done` → `pending`,质检回合**成功结束后**由平台置 `done`;维护点是 `works.status` 的唯一写口 `repo/works.ts` 的 `updateWorkStatus`。所以质检的待办就是**一条查询**,重启后补跑。批次 20 那句「不要把它写成一条 SQL 查询」随这次重构作废 —— 当时它是对的(语义为假),现在是假的(状态真的存在了)。

**触发/边界**:① 可能改变流水线状态的工具调用成功后敲门铃(清单在 `runtime/dispatcher.ts` 的 `NUDGE_CAPABILITIES`,挂在 `tools/registry.ts` 的 `dispatch()` 这个唯一漏斗上);② `host/serve.ts` 的 fixed-delay 定时器(默认 10s,`--dispatch-interval` 可配)兜底;③ **接待会话里那次立项不 nudge** —— 用户刚被切进新项目,还没看过目标就自动开工等于在他确认之前花他的 token。

**一定会停三层**:硬上界 `maxRounds`(默认 8,`--max-cascade-rounds` 可配)+ **尝试预算** `dispatch_attempts`(按 `(项目, todo_key)` 记账,默认 3 次;目标行动了就清零)+ **回合上界**(2026-11-25 起缺省是**看门狗的三道闸** —— 判「还在不在动」:无进展 10 分钟 / 单工具 10 分钟 / 每回合工具调用 200 次,`--turn-idle-ms` / `--turn-tool-ms` / `--turn-max-tool-calls` 可配;**总时长上界 `wallClockTimeoutMs` 改成可选**,`--turn-wall-clock-ms` 缺省 0 = 不设 —— 见下面「让回合可以跑得久」一节)。到界 / 预算用尽**不静默**:广播 `cascade_stopped` + 落一条 `system` 会话消息(预算用尽只在**第一次**用尽时播报,否则每 10 秒一条也是静默)。

> ⚠️ **`maxRounds` 数的是「派发次数」,不是「跑了几个 agent 回合」**(2026-10-05 真机钉住)。
> 拒绝执行(`runWorkItem` 的 `checkRunnable` 判这条工作项不该跑)与建会话失败都算一次
> 派发,却**没有叫醒任何 agent** —— 真机那条告警写着「8 个 agent 回合」,而 8 次派发里
> 只有 **2 个真回合**(其余 6 次 33 ms 内返回,四个角色的 SDK 会话里连一条 prompt 记录
> 都没有)。所以 `DrainResult` 同时给 `rounds`(派发)与 `turns`(真跑起来),两者都进
> 告警文案与 `cascade_stopped` 载荷;空转的那几次逐条进告警(谁 / 哪条待办 / 为什么没跑
> 起来,`formatIdleTrail`,超 6 条折成一行计数)。**改文案时别再把 `rounds` 写成「回合」。**

> 前两层管「**还要不要叫醒**」,第三层管「**已经叫醒的那一个回合还能跑多久**」—— 一个回合卡在某个工具上时前两层都拦不住(它占着项目 busy 闩,而账本记的是次数不是时长;真机现场是一个 worker 回合跑了 16 分钟还在 `curl` 文档)。到点由平台 `AgentSession.abort()` **真的打断**,然后**按超时处置**:还没终态就记 `failed`(经唯一写口写出 `work_failed` 事件 → 业务经理的汇报待办),它自己已终态 / 已 blocked 就不覆盖。**为什么是 `failed` 而不是留在 `in_progress`**:留着 = 静默死(不在任何 outbox 事件里、会被反复叫醒直到预算用尽、然后永久停在原地),而每次叫醒再买一个完整的墙钟上界。**Wave 1 只做完了判定与打断,运行期吃不到它**(宿主没把 `ServeOptions.turnWallClockMs` 接出去,于是「我调了上界」与「它根本没生效」在真机上长得一样);Wave 2 把那条线接上了,而且**两条路都要接**(`runAgentTurn` 聊天那条 + `runWorkInSession` 执行那条 —— 只接前者等于没接)。

> ⚠️ **2026-11-25:第三层缺省换成了看门狗,上面两处「墙钟上界」要按现场分开读**(见下面「让回合可以跑得久」一节)。到点之后的处置 —— 记 `failed`、为什么不是留在 `in_progress`、两条路都要接 —— **一个字没变**;变的是「什么时候算到点」。「16 分钟还在 `curl`」这一类**跑不到 16 分钟**:内置 `bash` 现在带着同样的默认超时,
到点由 SDK 杀掉这条命令、把超时当**工具结果**交还模型,回合不用整个作废;换成一个自己不会超时的工具,
则由单工具闸在它从**开始**起跑满窗口时打断整回合(按开始算、不按最后一次输出算 —— 一条还在打印的命令也算)。
而一个**一直在换步骤**的长回合(下面 `recover_failed_work` 那条读进 109,231 token 的合并)不再因为
「总共跑了多久」被砍。

**合并唤醒:少打扰甲方的第二刀(判定侧的时机收窄)**。写入侧只对「根工作项终态 / 里程碑 / `work_failed` / high|critical 阻塞」写 outbox —— **但真机复核发现它在扁平结构下是空转的**:用户自己的库**当时**是 `9 work → 9 root → 0 中间`(⚠️ **2026-10-05 复核三次,形状每次都不同,所以别把它当常量**:`9 root` → `1 根 + 4 子` → **同一晚 W3-③ 实测是 `0 work / 0 项目 / 0 工件`**(该库被清过)。判据永远是那两条 `SELECT COUNT(*) …`,**结论不变**:按「是根」判会让扁平库里的每条真活失去执行者),而**运行期任务提示词里明写着要建树**(`runtime/dispatcher.ts` 的 `decompose_project` 正文(`renderTask` 那一支,2026-10-08 实测在 `dispatcher.ts:2266`):
「多件产出同属**一个交付物**时,用 `parentWorkId` 把它们挂到一条根工作项下面」),
真机库却仍是 `9 work → 9 root → 0 中间` ⇒ **不是「没人告诉它」,而是「告诉了没做到」**(§9.4 已按此更正归因)。于是每条工作项终态都是「根终态」,全部照写。

> ⚠️ **这条归因错过一次,教训值得留**:它最初写的是「`grep -rn parentWorkId harness/` 是空的,
> 没有任何地方告诉项目经理要建树」—— 那个 grep **作用域漏了运行期任务提示词**,而后者正是本文件
> 自己认定为最强的那条通道(user message,recency 比 system prompt 强)。
> **「grep 不到」不等于「不存在」;先问「还有哪条通道我没想到」。**
> 而且这个错**改变了该修什么**:「没人告诉」→ 再加一句提示词;「告诉了没做到」→ **合规校验/机制**。

所以 `collectTodos` 生成 `report_downstream` 时再加两个条件之一:**攒够 N 条**(`--report-batch-size`,默认 **3**)或**最老的那条等了 T**(`--report-max-delay-ms`,默认 **5 分钟**,它是延迟上界)。⚠️ `work_failed` 与 severity ≥ high 的 `blocker_opened` **绕过窗口立刻叫醒**(它们影响时间表,甲方要能据此重新决策)。判定侧收窄的是**时机**,不是**资格** —— 它不按 kind / 位置丢掉任何一行;而「没到阈值的行根本没被消费 ⇒ `consumed_at` 不因合并而撒谎」这条推理写在 `runtime/dispatcher.ts` 与设计 1 §9.4。

> 预算**不是**判据,是**限流**,而且与批次 20 的 `stallStore` 有两处本质区别:它在库里(重启后还算数);它**不需要状态指纹**(没有「指纹漏一类状态 → 把真实进展读成无进展 → 掐死整条链」这条失败路径,真机踩过)。宿主**不持有任何跨排空状态** —— `CascadeState` / `stallStore` / `projectSignature` / 「最后一格预算给汇报」全部已删除。

> ⚠️ **「有声明没读者」的东西要定期复核 —— 但复核的判据是「真机库里的形状」,不是「grep 有没有」。** 合并唤醒这一刀的**起因**正是复核发现的:`repo/works.ts` 写入侧有一套完整的「按工作分解树判可打扰」逻辑,而真机库 `parent_work_id IS NOT NULL` 的行数是 **0**。
>
> 判据:`SELECT COUNT(*) FROM works WHERE parent_work_id IS NOT NULL`。**不是** `grep -rn parentWorkId harness/` —— 那个 grep 当时漏了运行期任务提示词,让我把归因搞错了(见上)。

> 会话池的键是 `(上下文, 会话, agent)`(`serve.ts` 的 `pooledKey`;上下文 = 对话挂的项目,没挂项目 = 这条对话自己 —— 批 3,2026-12-06,`runtime/turnScope.ts`;此前是 `(项目, 会话, agent)`、没挂项目记作 `<intake>`)—— 一个项目里五个角色各要一条自己的会话(工具面不同),而 024 之后同一个项目里还可以有多条对话线。哪条是项目对话由 `project_sessions.kind` 认(`ensureMainSession`)。

### 「甲方问了但没得到答复」与「重启后模型失忆」(2026-10-07 真机事故)

真机现场(接待会话 `s_muxgek4p7ipeqcol`):甲方 09:53 问「docker 里量化系统怎么配
dev/prod + CI/CD」,09:54 业务经理只回了一句「我先看下你之前留下的偏好」,
**然后就没有然后了**;09:57 甲方问「然后呢」,业务经理回了一份「三个项目都已 done,挑一个」
的菜单 —— **从头到尾一次都没回应那个 CI/CD 问题**。两个独立缺陷叠在一起:

| | 缺陷 | 判据落点 |
|---|---|---|
| ① | **回合想完、工具调完,却没有正文** —— `stopReason` 正常是 `stop`,不抛错、不超时、不是中断,而 `text` 还有那 22 字开场白。平台侧**所有判据都通过**,于是没有任何东西会响 | `TurnResult.unanswered`(`runtime/turn.ts`) + `serve.ts` 广播 `unanswered_turn` |
| ② | **服务重启后模型失忆** —— SDK 会话纯内存,`~/.sansheng/agent/sessions/*.jsonl` 落盘了但**从不读回**;而对话页读的是库 ⇒ **屏幕上看不出断裂,只有模型知道**。真机:`ps` 显示服务 09:56:56 起的,而甲方第一条消息是 09:53:37 —— **第一回合跑在旧进程里** | `renderConversationHistory`(`runtime/turn.ts`),由 `getOrCreateSession` 的 `fresh` 决定要不要重放 |

> ⚠️ **①的判据是两条,不是一条。** 真机那次**有**正文(那 22 字开场白),所以「text 为空」
> 抓不到它。真正缺的判据是「**最后一次工具结果之后没有正文**」(`textSinceLastTool`)——
> 开场白在工具之前,不能算答复。**只用 `text === ""` 会漏掉真机这一形态。**
>
> ⚠️ **①的作用域只有 `trigger.kind === "user"`。** 排空器叫醒的回合**以工具收尾是正常的**
> (那是活干完了),在那里报「没下文」是把常态说成故障 —— **报多了就没人看了**。
> 超时 / 打断的回合**一律不报**:那两条路各有自己的现场与告警,再叠一句等于把一个已知
> 状态说成另一个。
>
> ⚠️ **不替模型补话。** 这里只报事实并让甲方重发,平台**不生成任何占位正文** ——
> 编一句「我还需要一些信息」是把一次失败说成一次澄清(7-D)。
>
> ⚠️ **②只重放一次**(`fresh === true` 时)。会话还活着时历史本来就在 SDK 那一侧,再塞一遍
> 就是让模型把同一段对话读两遍;`userMessageId` 还要**排除本回合甲方这一句**
> (`handleUserMessage` 是先落库、后跑回合)。只重放 `user`/`assistant` —— `system` 是平台
> 内部通知,摆给模型只会凭空多出平台自说自话的内容。
>
> ⚠️ **②为什么不走 SDK 的 `SessionManager.open`**:SDK 会话文件按时间戳命名,平台从来没记过
> 「哪个 `project_sessions.id` 对应哪个文件」,对上也对不上;**库才是这个平台自己的真相**
> (迁移表、接待会话的 `DELETE`、立项时消息迁移都在改它)。
>
> 回归:`tests/platform/unanswered-turn.test.ts`(16 条,含**负样本**——不误伤正常回合与
> 超时回合;以及**自检**——正负样本验证重放判据本身没坏)。

### 对话是一等实体(2026-10-06,migration 024)

**用户原话**：「一个对话只能对应一个项目吗…… 我们需要支撑多对话对应一个项目的某个版本」

⚠️ **存储层早就支持多会话** —— `project_sessions` 上只有一条唯一索引,而它只约束接待会话。真正把模型钉死在 1:1 的是**上面四层**,024 只换了它们:
(⚠️ 2026-12-05 migration 043 起那条唯一索引**换了**:现在是「项目对话每项目恰一条」的
`idx_session_project_conversation`,「接待会话全局只许一条」那条已删 —— 见下面「领域模型重构批 2」一节。

| 层 | 之前 | 现在 |
|---|---|---|
| WS `send` | 只带 `projectId`,前端**无法指定**发到哪条 | 带 `sessionId`(**可省** = 主对话) |
| 会话池键 | `(项目, 角色)` ⇒ 两条线共用一个 SDK 会话 | `(项目, **会话**, 角色)` |
| WS 事件 | 不带会话维 | 七条消息类事件**必填** `sessionId` |
| 前端 | 单指针,没有列表 | `SessionPicker` 页签 + 「另开一条」 |

> ⚠️ **2026-12-05 起上表最后一行又变了**:`SessionPicker` 页签与「另开一条」入口都退场 ——
> 业务经理的对话是**一条跨项目的流**(主对话 / 另开的线 / 交付线都在里面,换线处一行小标题),
> 左栏只剩项目列表(见「业务经理跨项目对话 + 项目列表」)。服务端的三个会话端点
> (`GET /api/sessions`、`GET|POST /api/projects/:id/sessions`)**没动,只是前端不再有读者**;
> 存量的线程仍可在流里读。下文关于会话与线的纪律(事件必带 `sessionId`、主对话按 `kind` 认)照旧。
> ⚠️ **2026-12-06(领域模型重构批 3)起上表前两行又变了**:`send` 的新形状是 `{ conversationId, content }`
> (`null` = 新开一条;上表那一行现在是**过渡形状**,服务端在 `transport/hub.ts` 的 `resolveSend` 翻译,批 4 删);
> 会话池键的第一段从「项目」变成**上下文** —— 对话挂的项目,没挂项目就是这条对话自己
> (`runtime/turnScope.ts`)。见下面「领域模型重构批 3」一节。

**两条纪律**:
- **事件上的 `sessionId` 必填,`send` 上的可省** —— 事件漏传是「模型在 A 线说的话显示在 B 线面板」(**看不出来**);`send` 漏传是「落到主对话」(**看得见**)。
- **排空器触发的回合一律落主对话** —— 待办是**项目级**的,不属于任何一条甲方开的线。
  ⚠️ **「主对话」= 项目对话那条**(043 之前 `kind='main'`,043 起 `kind='project'`;`ensureMainSession`):按 `kind` 认,不按 `channel`、
  更不按「谁最新」—— 2026-10-07「已交付却业务经理不给甲方回复」就是这里漂了。

⚠️ **一场交付 = 一条独立对话线**(`kind='delivery'`;024–042 是 `thread`;名字取交付物标题)。真机上那个跑完的项目底下有 **8 条**会话(7 场交付 + 1 条内部)—— 全叫「主对话」时页签上是 8 个一样的标签。**存量行不重写 title**,读面用 `deliverable_artifact_id → 工件标题` 兜底(改存量 title 等于「为了好看去改事实」)。
⚠️ **交付线是「交付物的容器」,不是业务经理说话的地方**(2026-10-07):平台回合、播报、
未指定线的甲方消息都落主对话,否则第一条交付线一开出来甲方那条对话就再没人说话。

## 收口之后还能说话(2026-10-06)

⚠️ **`serve.ts` 里那条 `code: "project_closed"` 硬拒已删**。它让项目收口之后甲方**连一句都发不出去**,项目成了只读墓碑 —— 而交付物全在库里,「这个项目到底做成了什么」恰恰是验收时要问的第一句。

现在分两层,而**两层判的是不同的东西**(这里曾经把机制归属写混过,以代码为准):

| 层 | 判据 | 管什么 |
|---|---|---|
| `harness/authorize.ts` 的 `PROJECT_SCOPED_PREFIXES` | 能力 id 的**前缀在不在这个集合里** | 收口之后**还能不能调它** |
| `harness/authorize.ts` 的 `DIALOGUE_SURVIVES_CLOSURE` | **只有三项**:`project.read` / `project.open` / `project.close` | 上面那条的一处显式例外(「说话」类) |

| 收口后 | 能力 |
|---|---|
| ✅ 仍然可用 | `project.read` / `project.open`(开下一个版本)/ `project.close`;以及**前缀不在 `PROJECT_SCOPED_PREFIXES` 里**的那些 —— `client.*` / `memory.*` / `knowledge.read`(它们从来就没被收口挡过,不是靠 `DIALOGUE_SURVIVES_CLOSURE` 豁免的) |
| ❌ 被挡 | `project.update` 与 `work.*` / `collab.*` / `blackboard.*` / `change.*` / `blocker.*`(前缀在 `PROJECT_SCOPED_PREFIXES` 里,且不在上面那三项例外中) |

**豁免的是「说话」,不是「改」。** ⚠️ 另有一处**新的** `code: "project_closed"`
(`transport/http.ts` 的验收端点,029):它挡的是**给已收口项目补验收** ——
与那条被删掉的硬拒不是一回事(那条挡的是甲方说话,这条挡的是给一个已经生效的
不可逆结论补签)。 另:接待会话的 `renderProjectContext(null)` 从**空串**改成**列清单** + 新增 `project_list` 工具 —— 业务经理此前**没有任何一条路**能知道库里有哪些项目(`project_read` 要一个已知的 projectId,而那个 id 从哪来?)。

### 质检返工 + 两条兜底(2026-10-07)

> ⚠️ **下文按 `RULES` 的 `id` 说话,不按「第 N 条」** —— 序数会随增删漂
> (2026-10-08 加了 `rework_rejected_delivery` 之后,原来的「第 13/14/15 条」
> 全部平移了一格,而**没有任何检查会红**)。当前 `RULES` 与 `TODO_KINDS` 都是 **23** 条
> (2026-11-22 补到 20,2026-11-27 补第 21 条 `duty_due`,2026-11-30 补第 22 条
> `publish_docs` 与第 23 条 `check_integration`;计数由 `tests/platform/dispatcher-rules.test.ts` 钉住 ——
> 这句原先停在「18 条」,两次加规则都没人回来改,是 2026-11-28 核对时改准的)。

真机驱动:根工作项被质检**连续三轮 fail**,而 `turn_usage` 显示**三次审查之间一个执行回合都
没有** —— 两个缺陷叠加:`fail` 对**容器**是空操作(判 fail 走 `updateWorkStatus(in_progress)`,
而 `myOpenWorks` 排除容器 ⇒ 没人接手;工具当时对模型说的「原执行者会再跑一轮」是**假的**),
而每轮开头的 `closeIntegratedContainers` 又把它 8–16 秒内写回 `done` ⇒ 再审同一份没变的东西。
**修法不是「再退回一次」,而是让质检结论这条工件继续流转**(用户裁决:不搞「退回」概念)。
随后用户又提出兜底:「项目没有交付,且一段时间没有任何角色在干活,就去问问 PM 进度」——
**方向采纳、判据换掉**:不用「安静了多久」(墙钟启发式;批次 20 的 `stallStore` 正因此被删),
改用库里不需要猜的记录。

| 规则 | 判据(全是结构化列) | 叫醒谁 |
|---|---|---|
| `rework_failed_review` | 最近一次结论是 `fail` 且那之后这条工作项**自己**没有新产出 | **产出的作者**;没有自己的产出 ⇒ PM;第 3 轮起换人 |
| `escalate_abandoned_todo` | 账本 `notified_at` 非空(= 平台**真的停在那里**并播报过)且被放弃的待办**本来不归 PM** | PM —— **换手**,不是「再叫一次」 |
| `review_undelivered_project` | 项目 `active` + 工作项**全终结** + **零定稿交付物** + 真的安静(无待审 / 无 outbox / 无阻塞 / 无可整合的根) | 业务经理 |

⚠️ 后两条补的是**真空**:账本到顶在规则表里零读者(只有一条一次性 `system` 通知);而
「全终结 + 0 交付物」时收口要「定稿交付物 ≥ 1」、交付要「有定稿交付物」⇒ 两条都不成立。
⚠️ 兜底的命门是**乱响**:「安静」必须逐条排除「其实还有人在动」。完整叙事(两个缺陷的现场、
五处配套收窄、`superseded` 的边界、以及「为什么判据不能用墙钟」)在
`docs/DESIGN-PLATFORM.md` 的「质检返工与兜底」一节;**回归**:`tests/platform/rework.test.ts` ·
`tests/platform/stalled-project.test.ts`(17 条,四个变异自检)。⚠️ `rework_failed_review` 能走到真机,是因为
旧夹具是 `parentWorkId: null` 的「整合」—— **一个没有子项的「整合」**。

### 规则 `recover_failed_work`(2026-10-06 真机停摆补)

真机现场(项目「美股自动化交易平台方案设计·单报告合并版」):一条 worker 工作项单回合读进
**109,231 token** 后撞上墙钟上界(10 分钟)被 `abort()` 打断,记成 `failed`。
`work_failed` outbox 被消费了(业务经理确实被叫醒、去向甲方交代)——**然后再没有任何人
被叫醒**。直接跑 `collectTodos`:`runnable: 0, exhausted: 0`。

> ⚠️ **2026-11-25 补注:撞上的那个「10 分钟」是旧的总时长上界,它分不出「活大」与「卡死」。**
> 这一条合并 7 份报告、读进了 10 万 token —— 现在缺省改由看门狗判「还在不在动」
> (见「让回合可以跑得久」),这类回合**只有真的不动了才会被停**。当时的记录只有总时长与
> token 数,没有记它最后一步是否还在动,所以**不能断言**新规则下它一定跑得完。
> **本节的结论不变**:真的卡死时,该做的仍是让项目经理重新划范围,而不是原样重跑。

⚠️ **`exhausted` 也是 0**:不是「试够了所以放弃」,是**没有任何一条规则提到 `failed`**
(`blocked` 有 `resolve_blocked_work`,`failed` 一条都没有)。而「零待办」与「组织已经把活
干完了」在日志里长得**一模一样**。

**为什么叫 PM 而不是让 worker 重跑**:`execution.ts` 的 `disposeTimeout` 注释已经写明
「一次卡到墙钟的回合,自动重跑只是把同一段卡死行为再买一遍」。真机那条正是如此:
目标太大(合并 7 份报告)⇒ 原样重跑会同样超时。**该做的是重新划范围**。

> ⚠️ **迁移表加了一条边**:`failed: ["in_progress", "cancelled"]`。
> 写完任务正文后查证发现**它让 PM 做的第一件事平台会直接拒** —— `failed` 原来只有
> `in_progress` 一个出边。而只留复活那条边会形成一个真实的坑:PM 拆完、活干完了,
> **旧的 `failed` 出不来** ⇒ 它永远停在那儿 ⇒ 规则一直叫到预算用尽,
> **而 PM 做完了正事却收不了尾**。
> 这与 `cancelled: []` 不冲突:后者说的是「`cancelled` 自己没有出边」(真终态、
> 不可复活),这里是「**可以走进来**」。判据不是「终态不许出去」,是
> 「**终态不许被复活**」。

真机复跑已验证:PM 22:58 把失败那条**退役成 `cancelled`**、按报告章节**拆成 4 条**
新工作项,worker 随即开跑第一条。

### 规则 `close_finished_project`(2026-10-06 真机终局补)

真机现场(项目「美股自动化交易平台方案设计」跑完之后):11 条工作全 `done` +
全 `review_state='done'`、6 条 `review_verdict` 全 `pass`、outbox 空、
`openWorks/pendingQuestions/openBlockers/runningTurns` 全 0 —— **而 `projects.status`
永远是 `active`**。`project_close` 工具一直有生产调用方(`tools/project.ts`)却
**零自动触发**:11 条规则里没有一条管收口,`NUDGE_CAPABILITIES` 里也没有
`project.close`。**「代码里写了逻辑」不等于「它有读者」**(7-E 的复发)。

判据是**八件事同时不成立**(`runtime/dispatcher.ts` 的 `close_finished_project`):
非终态工作项 0 · 待审产出 0 · 未消费 outbox 0 · 等甲方的提问 0 · 未处置的答复 0 ·
未解决阻塞 0 · **定稿交付物 ≥ 1**(否则「工作项全 done 而甲方手上什么都没有」
不算完成) · 且**全部已交付**。全部只读结构化的列。

> ⚠️ **2026-10-08(029)又加了三条**:`acceptancePending` 非空(已交付、甲方还没表态)
> 或 `rejectedDeliveries` 非空(甲方拒收、还没重交)⇒ 也不叫收口。所以判据现在是 **11 条**。
> 那三条读的是 `delivery_verdicts` —— 与「定稿」是**两件事**(见下「甲方验收」一节):
> 在此之前收口门读的是**作者自己写的** `accepted`,等于读申请人的自我声明。

> ⚠️ **判据成立时不自动关闭,而是叫醒 `business_manager` 去判断** —— 收口不可逆
> (`closeProject` 对终态项目直接抛错、项目内能力随即失效),而「收不收口」是业务判断,
> 不是一行 `status` 能推出来的结论(§2.11.3)。终止判据 = `projects.status` 变终态
> ⇒ 落在一列上,重启后自动补跑、且**不会把已关闭的项目重新叫活**。
> 业务经理提示词(`business_manager.core.md`「最后一步」那一节)配套讲清
> **最终交付物是什么** —— 真机上「11 条全 done 而甲方要的那一份并不存在」过一次。


## provider 故障:看得见 + 自动降级(2026-10-22 · 批次 30)

> **用户原话**:「sansheng 有时候会遇到断网、token 限流的问题,导致正在干活的角色失败」。

### 之前:三层都不管 provider,故障是**静默的**

| 层 | 之前是什么 |
|---|---|
| 重试 | **在 pi SDK 内部**(`dist/core/agent-session.js` 的 `_prepareRetry()`),判据是**错误文本正则**(`isRetryableAssistantError`),默认 `maxRetries=3, baseDelayMs=2000`(退避 2s/4s/8s),配置在 `<dataDir>/agent/settings.json` 的 `retry` 段(三生从不写它)⇒ **同一家重试,不换家**;错误文案不匹配正则时**直接失败不重试** |
| 平台 | **零** provider 故障处理。`src/platform/` 全仓无 retry / failover |
| 故障落地 | pi 把 429/网络错变成一条 `stopReason:"error"` 的 assistant 消息(**不抛异常**),`session.prompt()` 正常 resolve;而 `runtime/turn.ts` 的 `message_end` 分支**只读 `role/usage/model`**(`usageSnapshotOf`)⇒ **错误原文既不进日志、不进库、不上屏**。工作项因此永远停在 `in_progress` 装忙;聊天回合则被报成 `unanswered_turn`(「这一回合没有给出任何答复」)—— **把限流说成了「模型没说话」** |

⇒ 「代码里写了逻辑 ≠ 它有读者」的又一次:**故障是静默的**,而排空器的尝试预算(3 次)会在 45 秒内烧光,三次全打在同一个限流窗口里。

### 现在:三件事

**① 看得见 —— 分类器 `runtime/providerFailure.ts`**

`classifyProviderFailure(message)` ⇒ `{kind, retryable, message, status?, errorType?}`,`kind ∈ rate_limit | quota | auth | network | server | unknown`。

⚠️ **顺序是判据的一部分**:`quota` / `auth` 必须**先于** `rate_limit` 判 —— 否则 `429 insufficient_quota` 会被判成「可重试的限流」,于是平台去换一家 provider(而额度是账户级的,换家没用)。`quota` / `auth` 的 `retryable` 是 **false**。

⚠️ **原文是 JSON 信封,必须先剥**(`unwrapEnvelope`):真机原文 =
`{"type":"error","error":{"type":"rate_limit_error","message":"已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)"}}`
—— 剥开后:**内层 message 的语义说了算**,内层 `type` 另存为 `errorType`(它可能与语义不一致 —— 只是线索,不是判据)。
⚠️ **剥信封不能把外层状态码丢掉**:网关的形状是 `{"type":"error","code":429,"error":{…}}` —— 外层 429 是**网关限流**,内层是服务端措辞;丢掉外层 ⇒ 内层没有状态码 ⇒ 退化成 `unknown`(不可重试)⇒ **不会降级** ⇒ 一次本可以换家的限流把活儿直接判死。⇒ `unwrapEnvelope` 现在返回 `outerStatus`,`status = parseStatus(lower) ?? outerStatus`。
⚠️ **`code` 是字符串时不是状态码**(OpenAI 的 `code: "insufficient_quota"` 是错误**类型**)⇒ 只认数字型的 4xx/5xx。

⚠️ **中文限额词必须进词表**:`用量上限` / `已达上限` / `积分不足` / `购买积分` —— 真机那条 429 里**一个英文额度词都没有**,只按英文词表判就会漏。

> 💡 **这条分类器的第一个真机样本,就是本批次自己的 worker 被打死的那一条**(2026-10-22):它烧掉 1.16M input / 223K output token 后撞上这条 429,`exit 0` 但只交出 1 个文件。⇒ **「provider 故障」不是假想需求 —— 它是在写这个机制的过程中当场发生的。**

`turn.ts` 的 `TurnResult` 加了两个**可选**字段 `providerError?` / `providerRetries?`;错误在 `message_end` 分支接住(⚠️ 只认 `message_end` —— 那是「事件时刻即终值」的那一条),并**不再判 `unanswered`**(同一个故障报两次 = 报多了就没人看了)。`providerRetries` 数的是 pi SDK 自己的 `auto_retry_start` 事件 —— 那一层重试原先**完全不可见**(界面上那句话会让人以为是「一次就挂」)。

**② 降级 —— 平台级换 provider**

`settings.providers[]` 本来就支持多 provider(`infra/settings.ts` 的 `ProviderConfig` / `activeProvider()`),但 `runtime/boot.ts` 只取 `activeProviderId` 那一个 ⇒ 限流时不会切。降级链是**平台级**的,不是 per-session:

- 候选 = `failoverCandidatesOf(providers, currentId, failedProviderIds)`(**纯函数**,`host/serve.ts`):除当前外的 provider,只留 `apiKey !== ""`、**有 env 映射**(`providerEnvKey` 有映射)、`resolveModel()` 非 null 的,**轮转**(避免每次都打同一家);
  ⚠️ **「有 env 映射」这一条是复核补上的**:当时三生的凭据**只**经 env 通道进 SDK,`agentDir/auth.json` 三生从不写 ⇒ 没有 env 映射的 provider(`amazon-bedrock` / `azure` / `github-copilot` / `huggingface` / `openai-codex` / `typesafe`)切过去**必然也拿不到 key**(它只有 `log.warn`,不报错)⇒ 那次降级是白降,而且这一家被记进 `failedProviderIds` ⇒ **后面再也不会选它** ⇒ 一台本来能用的 provider 被一次无谓的降级废掉了;
  ⚠️ **2026-11-28 起凭据不再经 env**(见下「明文 key 不进 `process.env`」),这条过滤在机制上已不是必需;**保留**是因为没有 env 映射的那几家本来就不靠「一个简单 key」—— 降级过去多半也用不了,放开它要单独验证,不夹带在别的事里顺手改;
- ⚠️ **忙闩检查**:`hub.runningTurns()` 里还有别的回合 ⇒ **不降级**。当初的理由是 `syncActiveProviderApiKeyEnv` 改的是**进程级 env**,在别的回合正跑时改会把它们打到 ⇒ **宁可这次失败,不要误伤别的回合**;那个理由随 env 通道一起退场了(现在每家 provider 一个 key,互不覆盖),这道闸**照旧保留** —— 放开它会改变降级的时序,同样要单独验证;
- 降级后 `disposeAllSessions()` —— 旧会话绑的是旧模型,继续用会把请求发到已经限流的那家;
- 降级**只发生在本回合没干过活时**(`turn.toolCalls.length === 0`):有工具调用就可能已有副作用(写文件、发消息、提交),**重跑不安全**;
- `quota` / `auth` / 回合超时 / 回合被中断 ⇒ **一律不降级**(超时那条纪律:「自动重跑只是把同一段卡死行为再买一遍」);
- 降级成功 ⇒ 工作项**不**记 `failed`,由排空器下一轮重新派发(工作项仍 `in_progress` ⇒ 仍在 `board.runnable` 里);
- 降级成功那一轮**不算失败**(`DrainTurnReport.failoverApplied` —— ⚠️ **别叫它 `providerFailed`**:那个名字挨着 `failed:false` 读起来像「provider 失败了」,而事实是「provider 故障了、但**有人接手了**」),且**重置这条待办的尝试预算**(`repo/dispatch.ts` 的 `resetAttempt`)—— provider 故障**不该烧掉**「叫醒 3 次」那个**给人用**的限流预算。
  ⚠️ `resetAttempt` 必须把 `notified_at` **一起清空**:灯亮着 = 这条待办已被判定为「叫不醒」(`escalate_abandoned_todo` 会据此把活儿换手给 PM)⇒ provider 故障降级成功之后那条活**仍然该由执行者接着干**。

**③ 有终态 —— 不再装忙**

不能降级时(没有备用 provider / 有副作用 / 鉴权或额度问题)⇒ 工作项经 `updateWorkStatus`(唯一写口)记 **`failed`**,自动写出 `work_failed` outbox 事件 ⇒ 业务经理向甲方交代,与墙钟超时那条路同一条纪律。
⚠️ **`updateWorkStatus` 的返回值不许丢**:它有三种「没成」(`ok:false` / `changed:false` / `deferred` 非空 = 事件 kind 没在 schema 里开)⇒ 日志断言「并写了一条 work_failed 事件」只在真的写了时才成立,否则那是一条**自信的假话**。

### 测试判据:变异自检要**真的**改坏一遍

分类器与接线测试(`tests/platform/provider-failure-classify.test.ts` 20 条 + `tests/platform/provider-failure.test.ts` 32 条)写完后**当场做了真变异**并实测变红:① `quota` 改成可重试 ⇒ 红;② 额度词排到状态码之后 ⇒ 红;③ 不剥 JSON 信封 ⇒ `errorType` 红;④ 剥信封丢掉外层状态码 ⇒ 红;⑤ `decideFailover` 三条纪律各去掉一条 ⇒ 红;⑥ 忙闩自我排除两个方向 ⇒ 红;⑦ 降级后不 `disposeAllSessions` ⇒ 红;⑧ 不记失败过的那家 ⇒ 红;⑨ 不过滤无凭据通道的 provider ⇒ 红;⑩ 不计 SDK 重试次数 ⇒ 红。

⚠️ **两次栽在同一件事上**(2026-10-22 复核):
- **「在语句前面加个注释」不是变异** —— `/*MUT*/ disposeAllSessions(...)` 里的注释**不会让语句失效**,调用照常发生 ⇒ 「改坏了却全绿」是假的,其实是「**根本没改坏**」。⇒ 变异必须**真的移除/改写**语句。
- **「assert 一下变异点找得到」不是可选的** —— `python str.replace` 不匹配时**静默不执行**、退出码 0、一个字节都没改(AGENTS.md 第 2 类静默失败)。⇒ 每次变异都要断言「改后那一行确实变了」。
⇒ 「测试是绿的」这句话在**变异实测过**之前不算数(第 3 类静默失败:一个坏掉的检查返回一个看起来正常的答案)。

⚠️ **夹具也会让断言失效**:夹具原来挑的备用 provider 是 `amazon-bedrock`(**无 env 映射**)⇒ 它被凭据通道判据排除 ⇒ 「切不回去」那条行为**根本不可能发生** ⇒ 断言它等于什么都没断言。⇒ 夹具挑 provider 时必须挑**真实可用**的那些。

### 前端零改动(两个「已有读者」的坐标)

- `error` 事件:`web/src/stores/chat.ts` 的 `case "error"` ⇒ `MessageList.tsx` 渲染 `error.code` / `error.message` ⇒ 新错误码 `provider_error` 自动上屏;
- 平台通知:`web/src/lib/platformNotices.ts` 的 `classifyPlatformNotice` 对不认识的前缀归 `other` 档、**正文原样渲染** ⇒ 新前缀 `⚠️ 供应商` 自动进项目页「组织运行态」。

⇒ **不许在前端加常量**(那会多一个没有读者的声明)。

### provider 全局刹车:退避期内不烧预算、冷却结束自动重派(批次 31 建立;2026-11-14 双轴化)

> **用户原话**:「如果当前项目还未完结,但是因为网络抖动、预算耗光等问题导致所有员工都停下来了,
> 我期望有一个周期性检查的机制,能够恢复起来,而不是等我来再启动任务」。
>
> 刹车之前:限流/断网期间排空器每 10s 重派一次,45 秒内把「叫醒 3 次」的预算烧光,
> 三次全打在同一个限流窗口里;预算烧光后 `escalate_stalled_work` 叫 PM,PM 也是模型回合
> ⇒ 同样失败 ⇒ 全组织瘫着,且每条待办都带着 `notified_at` 灯。
>
> **2026-11-14 双轴化(用户裁决)**:「额度用完先停下来;额度恢复以后这些任务
> 还都能唤起来」—— quota 从「记 failed 终态」改为**长轴刹车**(30min → 2h → 8h →
> **24h 封顶**),探测式恢复:冷却到期放行一次**探测回合**(立刻被 429 拒掉,零成本),
> 通 ⇒ 清刹车全部续跑;仍 429 ⇒ streak+1 继续退避。**auth 不进任何轴**(key 填错不会
> 自己好 = 配置问题,保持终态+交代)。

**判据落点:`src/platform/runtime/providerBrake.ts`(进程级内存,重启即清)**

- **哪些 kind 刹车(双轴,2026-11-14)**:
  - **短轴**:`rate_limit` / `network` / `server`(retryable —— 窗口自己会好);
  - **长轴**:`quota`(账户级额度,充值/计费周期滚动后**会恢复**;恢复信号 =
    探测回合成功 ⇒ 清刹车,停着的活自动续跑);
  - **不刹车**:`auth` / `unknown`(配置问题等不好 —— 烧预算 → 升级 → 业务经理
    向甲方交代才是对的;「预算是给人用的限流」的纪律对它们照旧成立)。
- **退避档位**:短轴 **30s → 2min → 8min(封顶 8min)**;长轴 **30min → 2h → 8h →
  24h(封顶 24h)**。episode 内 streak 不清零(退避单调变长,防「刹车 → 期满 →
  立刻再打」的抖动循环);「过了没有故障的一段时间之后再次失败」算新 episode
  (通知重播)。常量集中在 `providerBrake.ts` 一个文件,可经
  `ServeOptions.providerBrakeBaseCooldownMs / providerBrakeMaxCooldownMs /
  providerQuotaBrakeBaseCooldownMs / providerQuotaBrakeMaxCooldownMs` 覆盖
  (测试用它把冷却调到几十 ms 观察「到期自动恢复」;非法值整组忽略)。
- **刹车期内 `drainAll` 直接停**(`drainProject` 的 round 循环开头查
  `providerBrakeActive()` ⇒ `stopReason:"braked"`,不查待办、不 bump、不叫人);
  定时器每 10s 照常敲门,**恢复不需要新机制** —— 冷却一过,下一轮自然重派。
- **provider 造成的失败不烧预算、不留 `failed` 终态**(刹车本身就是那个机制):
  工作路径上 rate_limit/network/server/**quota** + **零工具调用** + 降不了级 ⇒ 工作项留
  `in_progress`(仍在 `board.runnable`),该待办 `resetAttempt`(attempts=0 +
  `notified_at`=NULL)。**auth / 回合超时 / 被中断 / 有副作用的回合
  (toolCalls>0)记 `failed`** —— 装忙与「自动重跑卡死行为」的纪律不变。
  ⚠️ 终态 ⇒ 待办消失 ⇒ `pruneAttempts` 把预算行整行删掉(「待办消失即预算作废」)——
  所以「烧预算」与「重置预算」在库里的分界是:终态 ⇒ 行没了;刹车 ⇒ 行在且 attempts=0。
- **成功清零**:任何一次**成功收尾**的回合(provider 没出错、没超时、没被打断、有答复;
  refused 不算 —— 它没调模型)立即 `clear()`,不等冷却过期;降级成功与用户重选
  provider 也清(原有)。清零之后下一次故障从 30s 第一档重新退避。
- **可见性两条**:① 刹车**第一次生效**时向项目内部会话落一条 `system` 消息,
  首行前缀 `⚠️ 供应商`(「同一条只播一次」:episode 内延长冷却只记日志;
  **解除时不播** —— 恢复是常态,播报只会淹掉组织运行态)。前端零改动
  (`platformNotices.ts` 对该前缀已自动归类)。② `ProjectLiveView` **不加字段** ——
  刹车是进程级瞬时状态,不是项目状态。

**回归**:`tests/platform/provider-brake.test.ts`(**18 条**)·
`tests/platform/provider-failure.test.ts` 32 条按新语义改了 3 处夹具
(④-1 换额度原文、④-5 与 M10 改期望,每处带注释)。
**变异自检**:`.probe/mutation-provider-brake.py`(**8 条,全部实测变红**;
每条真的改写语句并断言「改后那一行确实变了」)。

### 顺带修掉的两个缺陷(2026-11-25 · 对照 multica 的分类器逐条核对时实测)

**① SDK 自己重试成功了,回合仍被当成供应商故障。** Pi SDK 的真实顺序是:出错的回复先发一条
`stopReason:"error"` 的 `message_end` → 这一轮跑完之后才重试(`auto_retry_start`)→ 成功了再发一条
正常结束的 assistant `message_end`。三生把**第一条**出错事件直接当成这一回合的故障 ⇒ 一次被 SDK
救回来的限流也走完整的故障处置:广播 `provider_error`、启动刹车、这一轮没调过工具而又有备用 provider 时
白切换一次并销毁全部会话,而且这一轮被标成失败 ⇒ 待办不销账 ⇒ 下一轮把活重做一遍。
**修**:后面正常结束的 assistant 消息把 `providerError` 清掉(重试次数照留;**被中止的不算救回来**)。
⚠️ **旧测试喂的事件顺序与 SDK 相反**(先重试、后报错)⇒ 「重试成功」这个样本此前根本构造不出来。

**② 分类器三处误判**(`providerFailure.ts`;9 个样本里 **6 个落错类别**):

- 裸状态码的边界只排除数字 ⇒ 十六进制请求 id 里夹着的 `429` / `401` / `503` 被当成状态码
  (一个与限流无关的报错被判成「限流,可重试」,另一个被判成「鉴权失败,不可重试」)。边界加宽到也排除字母。
- 网络词表里没有 OpenAI Node SDK 那句裸的 `Connection error.`(pi-ai 的 OpenAI 兼容通道断网时的原话)
  ⇒ 断网被判成 `unknown`:**不刹车、不降级**,工作项直接记 `failed` 并烧预算。
- 403 的两种特殊形态被「状态码即鉴权」吞掉:`403` + usage limit 是**额度**、`403` + concurrent request limit
  是**限流**;两条规则排到状态码判定之前(与「quota / auth 先于 rate_limit」同一个道理:措辞的语义说了算,
  状态码只是线索)。

**回归**:`tests/platform/provider-failure.test.ts`(**36 → 44 条**:①「重试成功 / 最后一次仍出错 / 被中止」三条 +
宿主级两条「有备用 provider 也不降级」;另三条是上下文超长的会话丢弃,见下面 multica 一节的更正)·
`provider-failure-classify.test.ts`(20 → **32 条**,其中三条是**文件内**的变异自检 —— 把源码改坏再跑,
断言它当场落错类别)。`.probe/mutation-long-turns.py` 的 R1 钉住 ①。

### 还没做的(如实记)

- **per-session provider**:降级是平台级的,一个项目里的所有会话一起换;
- ~~**降级的 env 竞态**~~:**已核实闭合**(2026-11-13)—— 两条回合入口的忙闩都在第一个 `await` 之前**同步**置位(聊天路径 `handleUserMessage` 的 `hub.setBusy`;工作路径 `hub.acquireTurn` 在 key 空闲时同步 `busy.set`),`otherTurnRunning` 读的就是那份表,不存在「刚启动看不见」的窗口;钉子在 `tests/platform/busy-latch-granularity.test.ts`(「acquireTurn 同步占闩」);
- ~~**额度/鉴权不降级(不看归属)**~~:**已修**(2026-11-13)—— `decideFailover` 增加归属判断:quota/auth 故障时,若候选里有**不同凭据**(`apiKey` 不同 = 不同账号,`hasDifferentCredentialOf`)的 provider ⇒ 照常走后面的门降级;同凭据 ⇒ 维持不降级。夹具轴:`provider-failure.test.ts` 的 `sameCredential`(回归 36 条,含变异 ②③);
- ~~**降级落库可观测**~~:**读面已补**(2026-11-13)—— `GET /api/diagnostics/provider-failover`(从 `⚠️ 供应商` 会话消息聚合,近 20 条,设置页「供应商切换历史」默认折叠)。**结构化表仍没有**(KNOWN_GAPS 第 5 条照旧成立:这是审计聚合,不是遥测);
- **自动切回原 provider**:不做(要么靠健康探测、要么靠墙钟启发式,本项目两条都拒绝);
- **运行期证据**:`auto_retry_start` 只证到**源码级**(`agent-session.d.ts` 的事件定义 + `agent-session.js` 的发射点),**没做过一次真机 429**。

## multica 借鉴批次(2026-11-22 · migrations 035–038)

**背景**:对 `/Users/fuyao/Downloads/multica-main`(把 agent 当队友的 issue 驱动工作台)做了三路机制调研,
与三生逐项对照后落地六件借鉴 —— 每一件都对着三生已记录过的真机痛点;组织编排的核心(排空器/三道门/验收门)
两边是**相互印证**(multica 的 "done stays human" ≈ 甲方验收裁决 + 收口同意门;「队列在 DB、唤醒可丢失」≈ 批次 21 的无状态判定),**没有动**。

### ① 执行日志 `turn_events`(035):「他做了什么」落成可回放的行

- 症状:`TurnResult.toolCalls` 在回合内存里抓得全,却只被 `renderExecutionReport` 渲染成**散文**随日志漂走 ——
  排查 unanswered_turn / 墙钟超时 / 空转只能翻 stdout。
- 现在:**工具行在那次调用结束时同步写**(收到 `tool_execution_end` 就写,而且写在观察者之前 ——
  2026-11-25 起,见「让回合可以跑得久」);故障 / 标记 / 收口行仍在 `runTurn` 收口的 `finally` 写
  (与 `insertTurnUsage` 同一处、同一条纪律,两条出口各跑一次);
  一回合一组(`turn_id`),组内 `seq` 单调(**重发顺序契约**,读面按 seq 排不按时间戳 —— 同批写入同毫秒)。
  kind ∈ `tool | provider_error | marker | turn_end`(marker = 超时打断 / SDK 重试 / 无下文;
  `turn_end` = 收口行;闭集在 `repo/turnEvents.ts`,不建 CHECK)。
  **三种粒度三张表不混装**:正文(session_messages)/ 账(turn_usage)/ 轨迹(turn_events)。
- 读面:`GET /api/projects/:id/agents/:agentId/turn-events`(空 turns 是合法答案,不是读不到);
  成员面板「他说了什么」之下新增**「他做了什么」**(`components/members/AgentTurnLog.tsx`,词汇表 `member.turn-events`)。
  ⚠️ ~~只有已结束的回合(写入点在收口)~~ **2026-11-25 起进行中即可读**(工具行逐条落库);
  回合视图带 `finished` —— 没有收口行的回合**要么还在跑、要么是进程在它结束前退出过**,读面分不开这两种,
  所以界面只说「未结束」、不说「还在跑」。

### ② 忙时排队(036):甲方在忙时说的话不再拒收

- 症状:`hub.ts` 的 `send` 忙时回 `code:"busy"` —— 那句话**哪儿都没落**,而服务端指的路(「先中断」)在
  刷新/断线后的界面上可能根本没有入口(批次 32 的现场)。
- 现在:hub 忙分支走 `onUserMessageQueued`(未接线宿主维持拒收;没挂项目的对话 —— 当时叫「接待会话」——
  **批 3(2026-12-06)起也排队**,由宿主续跑而不是排空器,见「领域模型重构批 3」)⇒
  `handleUserMessageWhileBusy`:消息**照常落库广播**(它本来就是一条会话消息)+ 记账
  (`queued_client_messages.consumed_at IS NULL`)+ 广播 `message_queued`(前端一行「已排队,下一轮带上」,
  那条线的 `agent_end` 即过期)。**不跑回合** —— 收件人还占着闩。
- 读者是**新规则 `answer_client_message`**(与 `resume_client` 同族「有人刚对你说话」,PRIORITY 同档 1):
  **按线分组**(一条线一条待办,`DriverTodo.sessionId` 随待办传给宿主 —— 「排空器回合一律落主对话」的
  **显式例外**:回应必须落在甲方排队的那条线上,否则说得对但看不见);同线多条一轮全部带上
  (multica 的 "joined this run")。消费 at-least-once:回合成功才写 `consumed_at`。
- ⚠️ **renderTask 的两跳**:refs 存**账行 id**(消费用它),正文要 账行 → `messageId` → `session_messages`。
  第一版一跳直查消息表,每一句都渲染成「已不存在」—— 把接线错了说成数据没了(M4 变异钉住)。
- 唤醒有两条路:忙着的回合**结束时的门铃**(nudge,`drainProjectLoop` 不看项目 status ⇒ 收口项目也通)
  与 10s tick。三条旧断言(busy-latch ②⑧ / d1-d4 ④)按新契约改写(拒收 → 排队、不建第二条会话)。
- **2026-11-25 起先试补话,补不了才排队**:`handleUserMessageWhileBusy` 落库记账之后,先尝试把这句话
  **补进正在跑的那一轮**(见「让回合可以跑得久 · 补话」);受阻的情形(在跑的不是甲方触发的回合 / 发在别的线上 /
  会话还没建好或端口没有 `steer` / 一轮已补满 / `steer()` 自己抛错)照旧广播 `message_queued`,036 的行为不变。
  账是同一张(`queued_client_messages`):**看到送达回执、并且这一轮成功收尾**才销账。

### ③ 工作项级验收判据(037):「审什么」挂到被审的单元上

- 031 已把**项目级**判据结构化;multica 放 issue 级 —— 同一个道理:质检审的是每条产出。
- `works.acceptance_criteria` JSON 数组(纯加列,解析容错与 031 同款);`work_create` 可带 /
  `work_update` 整体替换(与 dependsOn 同一条语义,`[]` = 清空;严格读法 `readAcceptanceArg` ——
  类型错拒收,不静默当没给)。质检的 `renderPendingReviews` 逐条摆出(没给就明说「未给」);
  判据优先级阶梯里工作项级判据是**第 1 层**(在 goal 与 brief 之前);拆解提示要求逐条给;
  「计划」确认卡与工作项面板逐条显示。

### ④⑤ 结构化唤醒 `wakeups`(038)+ 保险丝:时间终于有了载体

- 「过两小时再查」「每天早报」此前没有载体 —— 排空器判据全是「库里的现状」,唯独时间不在其中。
- `wakeup_create / wakeup_list / wakeup_cancel`(新能力 `schedule.manage`,**只给业务经理** —— 排的是它
  对甲方与项目的自查节奏,不是执行角色的第二套排空器;`schedule.` 进 `PROJECT_SCOPED_PREFIXES`,
  收口后不再排新)。**工具数 41 → 44,能力 37 → 38** —— 设计两份文档的表/矩阵/计数同步过了一次显式评审
  (conformance E1–E8 全绿),client.test/tool-briefs 的计数哨兵同步。
- 判据铁律与批次 21 同条:到期是纯函数(`dueWakeups`),`wakeup_due` 规则只认 `tick`;消费
  (`markWakeupFired`:at → done / every → `last_fired_at` 续期)在回合成功之后。**保险丝三条**:
  错过折叠(every 超期 N 倍也只有一条待办)、预算闸(key 稳定 + `targetState` = 续期锚,点火成功预算清零)、
  **熔断**(`serve.ts` 排空前扫 `cancelExhaustedWakeups`:账本 `notified_at` 非空的 pending 唤醒自动
  `cancelled` + 落一条 `⚠️ 定时` 系统消息 —— 前端零改动,未知前缀落「记录」桶)。
  ⚠️ 熔断扫描在**宿主**侧不在规则里 —— 规则是纯查询,写库的活归宿主(§11.3 的结构保证)。
- cron 与条件唤醒(--until)如实不做(KNOWN_GAPS 同款处置)。

### ⑥ resume-unsafe:上下文超长换会话,不换家、不烧闸

- `classifyProviderFailure` 新 kind `context_overflow`(词表只收**带上下文语**的短语,裸 "too long" 不收;
  判序在限流之前 —— 400+超长不是限流,换了家也一样撞)。`retryable=false`(换家没用)。
- 处置 = **换新会话**:`disposeOneSession`(精确到 `(上下文, 线, 角色)`,不动无辜角色);工作项**不记 failed**
  (仍 in_progress,下一 tick 重派,新会话从库里重放历史);**不刹车**(病在会话不在供应商)。
- 新报告标志 `sessionReset`:不消费、`failed:false`,但**与 `brakePaused` 差一条 —— 不重置尝试预算**:
  重试买的是新会话,历史本身超限时新会话一样撞,「叫醒三次」的预算正是防无限换会话的那道闸(multica 的
  resume-unsafe 同款推理)。

**回归**:`tests/platform/turn-events.test.ts`(9;2026-11-25 起 **17**)· `busy-queue.test.ts`(3,真 WS 端到端含跨线)·
`work-acceptance.test.ts`(8)· `wakeups.test.ts`(8)· `context-overflow.test.ts`(4);
`dispatcher-rules` 闭合计数 18 → **20**;`reset.ts` 清单 +3 表;`tool-briefs`/`client` 计数 41 → **44**;
web 侧 `text-budget` 基线 9,425 → **9,609**(全部是本轮带回归的新 UI 文字)。
**变异自检**:`.probe/mutation-multica-borrow.py` —— **13 条全部实测变红**(M9/M10 第一轮漏网,
补了「负样本也有账本行」与「周期边界差一分钟」两条判据后才咬合 —— 漏网是判据弱,不是变异弱)。
> ⚠️ **2026-11-25 更正:上面那句对 M13 不成立。** 它只把 `disposeOneSession` 的**原因文案**改成 `MUT`,
> 会话照样被丢弃,而没有任何测试读那句话 ⇒ **它从来没咬合过**(在干净的 master 检出上施加它,
> `context-overflow.test.ts` 照样全过)。现在:M13 改成真的拿掉工作路径的丢弃,新增 M14(聊天路径同样拿掉),
> 判据是 `tests/platform/provider-failure.test.ts` 的 ⑧ 三条;脚本 13 → **14 条,14/14 实测变红**。
> 教训与「在语句前加注释不算变异」同一条:**变异绿了有两种可能** —— 判据没生效,或者**改得不够坏**。

## 让回合可以跑得久(2026-11-25 · 看门狗 / 轨迹逐条落库 / 补话)

**背景**:2026-11-24 对 multica 做了第二轮对照(逐文件读它的运行时)。约束不变 —— 三生的设计思路不动
(判定读库里的结构化事实、判据只有一处、读不到不渲染成「没有」),只挑对着三生**已记录的真机痛点**的机制。
落地三件,顺带修掉两个缺陷(记在上面「provider 故障」一节)。组织编排的核心(排空器 / 三道门 / 验收门)没有动。

> ⚠️ **这一批在分支 `feat/long-running-turns` 上做的,2026-11-26 并入 master**(提交以 `git log` 为准)。
> **并入时下面两件事还没有做**:没有与真 SDK / 真模型实测(见本节末);看门狗的三个数没有经甲方逐项确认。
> ⚠️ **看门狗的三个数(10 分钟 / 10 分钟 / 200 次)是实现时按推荐值落地的,没有经甲方逐项确认,也没有真机样本校准。**
> 取值的理由只有一条:前两个与旧墙钟的数值相同,于是**今天能跑完的回合一个都不会被新规则砍掉**。调整走命令行,不用改代码。
> ⚠️ **三件都只验证到「真宿主 + 真适配层 + 假会话」这一层,没有与真 SDK / 真模型实测**(见本节末)。

### ① 看门狗:按「还在不在动」判卡死,不再按总时长砍回合

旧墙钟(10 分钟**总时长**)回答不了「它还在不在动」:一个读进 10 万 token 的合并回合与一条卡死的命令
受到同样的处置。multica 的同款推理:窗口该回答「最长的合法静默步骤需要多久」;它的值从 5 分钟一路
调到 2 小时,每次都是因为砍短了真实的活。

**三道闸(判据与常量都在 `runtime/turn.ts` 这一个文件;缺省生效)**:

| 闸 | 缺省 | 判据 | 命令行 |
|---|---|---|---|
| 无进展 | 10 分钟 | **没有任何事件、也没有工具在跑**,持续超过窗口 | `--turn-idle-ms` |
| 单工具过长 | 10 分钟 | 一个工具从**开始**起跑满窗口(外加宽限,让自带超时的工具先自己收场) | `--turn-tool-ms` |
| 工具次数 | 200 次 | 第 201 次工具调用**开始**时 —— 恰好用满后正常收尾的回合不碰 | `--turn-max-tool-calls` |

- **总时长上界改成可选**:`DEFAULT_WALL_CLOCK_TIMEOUT_MS = 0`(不设),`--turn-wall-clock-ms` 显式给正值才生效
  (想给成本设硬顶的项目用它)。
- **三种到点与墙钟走同一条路**:`timedOut` + `TurnTimeoutScene.cause`(`wall_clock | idle | tool | tool_count`)⇒
  下游处置一个字不改(工作路径记 `failed` + `work_failed`;聊天路径广播 `turn_timeout`)。轨迹标记行与报告首行
  写明是哪一道闸 —— 事后分得清「跑得久」与「不动了」。
- **「在动」= 收到了事件**:工具的持续输出(`tool_execution_update` → `tool_update`)也算。无进展闸看的是
  **最后一次事件**的时间,不是最后一次模型输出。
- **单工具窗口按「开始」算,不按最后一次输出算** —— 一条不停打印的命令(`tail -f`)也被兜住。
- **内置 `bash` 的默认超时与封顶**(`agentRuntime/pi/bashTimeout.ts`):SDK 的 bash 没有「只停这一次工具调用」的
  入口,但它自己支持 `timeout` 参数 ⇒ 给它包一层(**同名的自定义工具覆盖内置**,经 `customTools` 交给会话):
  模型没给就补上单工具窗口,给了就封顶到同一个数。到点由 SDK 杀掉这条命令、把超时当**工具结果**交还模型,
  回合不用整个作废。判据是两个纯函数(`resolveBashTimeout` / `bashTimeoutDescription`),包装函数不含逻辑。
  ⚠️ 只在 `bash` 属于该角色的工具面时才包;别的工具超时仍然只能整回合停。
- **宿主接线**:`host/serve.ts` 的 `turnLimits(opts)` 把四个上限交给**两条**执行路径(聊天 `runAgentTurn` 与
  工作 `runWorkInSession` —— 只接一条等于没接,`turnWallClockMs` 当年就是判定做完了、宿主没接线);
  单工具窗口同时交给会话工厂(`CreateSessionFn.toolTimeoutMs`)。写第一条宿主级判据时它当场抓到一处死接线
  (适配器算了 bash 超时,却没把窗口转交给建会话那一层)。

**回归**:`tests/platform/turn.test.ts`(38 → **50**:三道闸各一条正样本 + 四条负样本)· `execution.test.ts`
(34 → **40**:三道闸到点后的处置逐道过)· 新 `bash-timeout.test.ts`(**13**)· 新 `turn-watchdog-host.test.ts`
(**7**:真宿主 + 真 WS —— 工作路径三道闸逐道、聊天路径的无进展闸、单工具窗口到了会话工厂、两条负样本)·
`agent-runtime-events.test.ts`(7 → 9,含 `tool_update` 的翻译)。
**变异**:`.probe/mutation-long-turns.py` 的 W1–W12 / B1–B3 / S1–S3 / H1–H4。

### ② 轨迹逐条落库:「他做了什么」回合进行中即可读

multica 对照的「先落库后广播」。轨迹此前在回合收口时整批写入 ⇒ 回合进行中、断线期间、刷新之后都看不到
它做到了哪一步 —— 回合越长这越要命。**无新迁移**(035 的行为变更;类别闭集在 TS)。

- **写**:`runtime/turn.ts` 在那次工具调用**结束时**(`tool_execution_end`)同步写一行,且**写在观察者之前**
  (`onEvent` → WS)—— 前端收到 `tool_end` 回查读面时那一行已经在。收口的 `finally` 只补故障 / 标记行与最后一行
  **收口行** `turn_end`(kind 闭集 `tool | provider_error | marker | turn_end`);`seq` 回合内连续。
- **收口行是「这一回合已经结束」的库里凭据**:没有它的回合要么还在跑,要么是进程在它结束前退出过。
  ⚠️ **本回合只要有一次轨迹写入失败过,就不写收口行** —— 缺行的回合配上「已结束」的章会被读成「它就干到这」。
- **读**:`transport/http.ts` 的 `agentTurnEvents` ⇒ `AgentTurnView.finished`;收口行只当凭据,不进事件列表。
- **界面只说「未结束」、不说「还在跑」** —— 读面分不开「正在跑」与「进程中途退出」(与 `runtime: "unavailable"`
  同一条纪律:读不到的别说成一个具体状态)。
- **前端刷新**:`stores/chat.ts` 新增 `turnLogRevision` —— 收到 `tool_end` 时递增(**先敲再判本地轮表**:刷新之后
  轮表是空的,轨迹照样在长),`resyncAfterReconnect` 里无条件递增(断线期间落库的行靠这一次补齐);
  `lib/data.ts` 的 `useAgentTurnEvents` 依赖它。

**回归**:`tests/platform/turn-events.test.ts`(9 → **17**:进行中可读 / 先落库后广播 / 未收口 / seq 连续 /
写失败不盖章 / HTTP 读面)· 新 `tests/web/turn-log-refresh.test.ts`(**10**)。**变异**:同上脚本的 L1–L10。

### ③ 补话:业务经理回答期间甲方可以继续说话

忙时排队(036)此前在界面上**够不着**:业务经理回答期间输入框是禁用的,排队只在刷新之后、或从别的对话线
发话时才触发。回合越长,「等一下,需求改了」就白等越久。multica 的同款机制,取其关键一条:
**排队成功不是送达回执** —— 补进去的话可能和回合结束赛跑而留在队列里等下一次运行。

- **端口**:`agentRuntime/types.ts` 的 `RuntimeSession` 新增**可选**的 `steer` / `clearQueue`;pi 适配器**有才暴露**
  (测试注入的假会话多半没有 ⇒ 宿主自动退回排队,036 的行为一字不改)。
- **判据只有一处**:`runtime/steer.ts`(纯函数)的 `steerBlocker` —— 只对**甲方触发**的回合、且这句话发在
  **那条回合所在的线**上;一轮最多补 3 句(`MAX_STEERS_PER_TURN`);送达回执 = 一条用户消息**开始了**
  (`user_message_start`)且正文与目标**逐字相等**。
- **事件翻译**(`agentRuntime/pi/events.ts`)新增两条:`user_message_start`(**只翻用户**的 `message_start`)与
  `queue_update`(队列快照)。形状不认识不抛(没有 message / 没有队列字段 ⇒ `null` / 空快照)。
- **接线**(`host/serve.ts`):在飞登记表从「一个 abort」扩成一条记录(trigger + steer 入口);
  `handleUserMessageWhileBusy` **先落库记账,再尝试补话**,补不了照旧排队并广播 `message_queued`;
  补成了广播新事件 `message_steered`。
- **账怎么记(at-least-once)**:**看到回执、并且这一轮成功收尾**才销账(`consumed_at`);没看到回执 /
  这一轮失败或被中断 ⇒ 账行留给下一轮的 `answer_client_message`,同时 `clearQueue()` 丢掉 SDK 里残留的半句
  (否则下一次运行开头它会再冒出来,同一句说两遍)。
- ⚠️ **两处顺序是读 SDK 源码才定下来的**:① **先登记、再调 `steer()`** —— SDK 在 `_queueSteer` 里**同步**广播
  队列快照然后才返回,登记晚了那次快照就对不上(`steer()` 会先展开 `/技能名` 与模板,回执要逐字比的是
  SDK **实际排进去**的文本);② **补话串行** —— 一次只有一句在排队途中,快照到的时候没对过快照的条目
  只可能是刚发出去的那一句。另加一道「这一轮已收尾」的闸(收尾之后 SDK 会把它排进**下一次**运行)。
- **前端**:回答期间输入框**可发**(`ChatSurface` 的 `send()` 与禁用条件都不再看「甲方通道在跑」);
  状态行「正在回答 · 现在发的话会补进这一轮 · Esc 中断」**只在甲方亲自触发、且就在这条线上的回合在跑时才说**
  (与服务端 `steerBlocker` 同源 —— 业务经理向甲方播报的那一轮补不进去,对它说「会补进」是假话);
  `message_steered` 提示行与「已排队」互斥,那条线上一次 `agent_end` 即过期。

**回归**:新 `tests/platform/steer.test.ts`(**22**:纯判据 10 条 + 真的适配层 3 条 + 端到端 9 条,
含「展开过的文本」「不相关的用户消息」「送到了但被中断」三条容易漏的)· 新 `tests/web/steer-note.test.ts`(**11**)·
`session-threads.test.ts`(11 → 12)。`composer-channel-status` 与 `cross-project-flush` 的断言一个字没动,只把标题里的说法改准。
**变异**:同上脚本的 T1–T18 / S1–S3(T7 第一轮漏网 —— 「被中断」那条测试里话没送进去,销不销账没区别;
补了「送到了但被中断」的样本后才咬合:漏网是判据弱,不是变异弱)。

**整批的账**:`.probe/mutation-long-turns.py` **51 条全部实测变红**(L1–L10 / W1–W12 / B1–B3 / S1–S3 /
H1–H4 / T1–T18 / R1);`mutation-multica-borrow.py` 14/14(见上节更正)。web 侧 `text-budget` 基线
9,669 → **9,753**(AgentTurnLog / ChatComposer / ChatSurface 的新 UI 文字)。

### 没做的 / 没验证的(如实记)

- **没有与真 SDK / 真模型实测**:补话、内置 bash 的覆盖、看门狗三道闸,端到端测试用的都是真宿主 + 真的适配层 +
  按 SDK 源码写的假会话。真机上第一次跑的时候盯三件事:① 业务经理回答期间发一句话,成员面板里那一轮的轨迹
  应当**在它说完之前**就多出那句补话;② 一条超过 10 分钟的 `bash` 命令应当以「超时」的**工具结果**收场,
  而不是整回合被停;③ 真被停掉时,轨迹里的标记行应当写明是哪一道闸。
- **看门狗的三个数没有校准**(见上)。**电脑休眠时的时钟没有处理**:看门狗读的是 `Date.now()` 墙钟 ——
  回合进行中合上盖子睡一觉,醒来时睡掉的时长会被算进「无进展」与单工具窗口,一个还在正常跑的回合会被当成卡死。
  multica 专门用只累计机器醒着时间的时钟来量静默(`server/pkg/awakeclock`)。旧墙钟同样按墙钟算,
  所以这不是本批引入的;要修得先在真机上确认 Node 的单调时钟在 macOS 休眠时走不走。
- **补话的边界**:只到**甲方发话的那条对话**上甲方触发的回合;发在别的线上照旧排队。
  (2026-12-05 写下这条时是「只到主对话;接待会话忙时仍是 `code: "busy"`」—— 领域模型重构批 3 起没挂项目的
  对话也排队 / 也补话:`trySteer` 按对话找那一轮,不再取「主对话」。)
- **取消 / 改派工作项不会停掉正在跑它的回合**:核对下来今天**走不到**这个场景 —— 能改工作项的是项目经理与
  两个执行角色,它们的回合在排空器里**串行**跑;与它们并发的只有甲方的回合(业务经理,不持 `work.update`)。
  ⚠️ 这是读代码得出的结论,**没有测试钉住**;以后如果放开并发,要先补它。
- **调研里照出、这一批没动的**(2026-11-25 复核仍在):唤醒(038)—— `every` 没有次数上限也没有到期、
  `fired_count` 只写不判;**收口后到点的唤醒仍然会点火,但只剩一条路**(定时器不再扫收口的项目 ——
  `drainAll` 只列 `active`;而 `dueWakeups` 与 `wakeup_due` 都不看项目状态 ⇒ 甲方在收口项目里说一句话之后的
  门铃会把它叫起来。临时探针实测:收口项目上 `collectTodos` 照样产出 `wakeup_due`,直接排空真跑 1 个回合、
  唤醒置 `done`。`authorize.ts` 里「项目收口后不该再点火」那句注释说的意图与此相反);
  人没有取消入口(HTTP 无端点、界面不可见);`tools/schedule.ts` 校验的是 1 分钟、报错文案却写「10 分钟」。
  ~~执行者的任务正文(`execution.ts` 的 `composeWorkPrompt`)只有标题与目标,**不带工作项级验收判据**(037)——
  判据只摆给质检看,执行者要到返工那一轮才第一次见到。~~ **已修**(2026-11-27,随「职责」一批):
  `composeWorkPrompt` 逐条带上工作项的验收判据(判据在动手前就到做事的人手上)。
  ⚠️ 上面唤醒(038)的几条**仍然没动** —— 职责(039)是另一套机制(有自己的表与规则),没有顺手修唤醒。

## 交付物放到飞书(2026-11-29 · 041:飞书文档 + 「交付物」页)

**用户原话**：「你看看 sansheng 现在让我验收的东西,我都找不到在哪里。我觉得要正式一点,
我们应该有一个专门的页面来展示项目交付物,以及交付物一定是要飞书文档,不要单独放在本地了,
我在手机上也能看到,本地已经装了飞书的 cli,我想项目经理来操作,
将所有的文档相关的交付物都放到飞书文档上面。」

**这一批做三件事**:① 一个**交付物页**(左栏第 5 项),一个项目的全部交付物在一处;
② 文档交付物**放到飞书**(项目经理操作,平台代他调 `lark-cli` 并读回核对);
③ **平台保证**:没放到飞书的文档交付物**不交付给甲方**。

### ① 平台保证:没放到飞书就不交付

| 环节 | 落点 |
|---|---|
| 「已放到飞书」的判据 | `okPublishedArtifactIds()`(`storage/repo/deliverablePublications.ts`)—— **只有 `status='ok'` 的行才算**;`incomplete` 不算 |
| 叫醒项目经理去发 | 规则 `publish_deliverables`(`runtime/dispatcher.ts`)—— 一条待办带上**全部**没发的定稿,不是一个回合一份 |
| 拦住交付 | 规则 `handover_deliverable` 里 `awaitsFeishuDoc(...)`;**开交付线那处再判一次**(`handoverAllowed`,纵深防线) |
| 开关 | 设置页「飞书」那一节(`requirePublish`,缺省**开**) |

⚠️ **两道门都读同一个函数**(`awaitsFeishuDoc`)—— 两份定义会漂,而这个项目为「两份定义迟早漂」
付过好几次代价。⚠️ **代码服务不在这条限制内**(`needsFeishuDoc` 只认 `html_report`):
它的主体是仓库坐标,不是文档。

⚠️ **飞书不通时**:不产出发布待办、**不烧**那条待办的尝试预算(基础设施故障不烧
「组织试过了没进展」的额度,与 provider 刹车同一条纪律)、落一条 `⚠️ 飞书` 平台通知
(同一轮故障只播一次)、退避 5 → 15 → 60 分钟**自动探通后续跑** —— 不需要人来重启
(用户裁决 2026-11-14:「有一个周期性检查的机制,能够恢复起来」)。

### ② 项目经理怎么「操作飞书」

他**没有 `code.*`**(跑不了命令)⇒ 做成工具 `deliverable_publish`(能力 `deliverable.publish`,
**只给项目经理**):平台替他调 `lark-cli`,读回核对,然后把地址记进库。

- 发**交付物自己的正文**(`html_report` ⇒ 项目仓里那份 `.html`),或用 `file` 指向
  **项目仓里的 Markdown 成稿**(正文只是一页导读、成稿是单独文件时 —— 真机:GMSR 攻略的
  成稿是 516 KB 的 `docs/GMSR-Q-Corsair-Guide.md`,交付物正文只是 25 KB 的交付说明页)。
- **同一份内容不重复发**;上一次「导入不完整」的,**默认不再拿同样的内容重发**(免得堆出一堆残缺文档)。
- ⚠️ **「发成功了」是平台核对出来的,不是模型说的**:读回来比对**结尾指纹**
  (`feishu/markdown.ts` 的 `docLooksComplete`)。截断只丢尾巴,所以核对结尾就够。

⚠️ **真机测出来的两条硬事实**(2026-11-29,已实测):
1. **飞书导入对单张表格约有 2000 个单元格的上限**,超了会把那张表**连同后面的全部内容**
   丢掉,而 `lark-cli` 报的是 `success`。⇒ 发送前把过大的表拆成几张续表
   (`splitLargeTables`),并在**读回**时核对结尾。
2. **飞书读回来的是带标签的 Markdown**(`<h1>…</h1>`)⇒ 指纹比对时**两侧都要剥标签**,
   否则标签名里的字母混进正文,指纹永远对不上(这个 bug 被变异自检当场抓出来)。
3. ⚠️ **临时目录必须在字面的 `/tmp` 之下**:macOS 上 `os.tmpdir()` 是 `/var/folders/…`,
   而 `lark-cli` 的允许根判断是字面的(放在那儿一律被拒 `unsafe file path`)。

### ③ 交付物页(2026-11-29 是左栏第 5 项;2026-12-05 起是项目详情的「交付物」分段)

⚠️ 2026-12-05(领域模型重构批 1)之后:入口是 `#/projects?project=X&section=deliverables`
(`DeliverablesSection`),「待你验收 N」在项目列表每一行 / 左栏项目行 / 详情页签上三处可见;
旧地址 `#/deliverables?project=X` 重定向到这个分段。下面两条读面与判据一个字没动。

- 路由 `#/deliverables`(`?view=awaiting|all` 与 `?artifact=` 进地址,缺省**不写进地址**)。
- 页面 `web/src/features/deliverables/DeliverableBoard.tsx`;判据层
  `web/src/entities/deliverables.ts`(交付物五步的名字/筛选/文案 —— 与工件序列行**共用一份**,
  同一个状态不许有两种说法)。
- 读面:`GET /api/projects/:id/deliverables`(**服务端算计数**,前端不自己数)、
  `GET /api/feishu/status`(设置页那一节)。
- 飞书文档只给**外链**(新标签 + `noreferrer`),**不内嵌**(全站不许出现带 `src=` 的 iframe)。
- 验收动作**就在那张卡上**(紧凑形态:理由框默认收起,点「要改」才展开 —— 一屏 9 份时
  每张都摊开一个输入框,页面就只剩表单了)。

### ④ 交付时给甲方发一条飞书消息(043,2026-12-01)

用户目标「**我在手机上也能看到**」的最后一条腿:飞书文档链接做到了(甲方在飞书里点得开),
但**他得自己去找**。而三生的界面在 `127.0.0.1` —— 甲方在手机上**打不开它**。

⇒ 交付的那一刻,平台给甲方发一条飞书消息:交付物标题 + 飞书文档地址。
收件人 = **登录 lark-cli 的那个人**(本产品是单用户的:甲方就是这台机器的主人);
身份用 **bot**(「三生」在说话;bot 有 `im:message:send_as_bot`)。

- ⚠️ **通知失败不许阻塞交付**:交付是**库里的一行**(交付会话 + 发布记录),
  消息只是通知。发不出去时交付照旧成立(甲方在界面里照样看得到),只是他手机上
  没收到提醒 —— 平台如实记一笔,**不假装发过**。
- ⚠️ **没有飞书文档地址就不发**:一份没放到飞书的交付物,消息里没有他能点开的东西,
  那条消息只会变成又一条「系统在响」的噪音。
- 钩子在 `dispatcher.ts` 开交付线的那一处(`notifyDelivery`),宿主注入
  (`host/serve.ts`);没接这个钩子 ⇒ 不发通知(交付照旧)。

⚠️ **真机实测抓到的 bug(单测抓不到 —— 假 runner 不看 `--as`)**:
`larkCli.ts` 的 runner **无条件追加 `--as user`**,把调用方显式写的 `--as bot` 覆盖了
⇒ 通知变成「甲方以自己身份给自己发消息」,而 user 身份没有 `im:message:send_as_user`
权限 ⇒ **一条通知都发不出去**(真机报 missing required scope)。
⇒ 修成「**调用方显式指定了身份就不覆盖**」,并补了两条判据(带 / 不带 `--as` 两条路)。

### 回归与变异

`tests/platform/feishu-docs.test.ts`(39)+ `feishu-host.test.ts`(+1 端到端:交付那一刻
真的调了 `im +messages-send`,正文带飞书地址);
变异 `.probe/mutation-feishu-deliverables.py`(F1–F38,含通知三条与身份一条)。

### 现状(2026-12-01)

飞书上**只留两份**给甲方:导读与验收说明 + 成稿全文;32 份内部记录的文档已删(进回收站,
可恢复)。实例里 17 份提示词已全部恢复出厂(6 份落后的已更新;备份与 git 记录在
`~/.sansheng/harness/`)。**待你答的两个问题**仍在(六转等级 / 是否收口)—— 它们挡着
正式交付(有未答提问时平台不追加交付,这是既有纪律)。

### 还没做的(如实记)

- **飞书里那个空的「三生交付物」文件夹**(2026-11-29 联调残留):token 找不回
  (列目录要 `space:document:retrieve` 权限,当前没有)⇒ **要甲方手动删**。
- **「在飞书里直接验收」**(在飞书文档里点「接受」):没做 —— 现在的验收仍在三生界面
  (飞书文档是给甲方看内容的,不是给甲方签字的)。
- **飞书登录的续期凭据 2026-12-06 到期** —— 届时 `lark-cli auth login` 重新登录一次,
  否则发布会以「没登录」停住(平台会播报并自动续)。

### 没做的 / 没验证的(如实记)

- ~~**没有与真模型实测**~~ → **2026-11-30 已实测**(真模型、真 lark-cli、你的真实库):
  排空器叫醒项目经理后,**他真的调了 `deliverable_publish`**,一轮(9 分钟)里把 16 份定稿
  交付物发成 **30 份飞书文档**(16 份正文 + 14 份成稿/章节文件),平台读回核对全部通过,
  `unpublished` 归零。
  ⚠️ **他做得比要求的多**:任务正文只说「对每一份调 `deliverable_publish`」,而他自己发现
  「交付物正文只是一页导读、真正的成稿是仓里另一份 `.md`」,于是**又用 `file` 发了一份成稿**
  (成稿交付物 → `docs/GMSR-Q-Corsair-Guide.md`;各章节交付物 → 对应的 `docs/sections/*.md`)。
  ⇒ `file` 参数不是「备用的第二条路」,是**成稿页的正解**。
  ⚠️ **一轮 30 份文档 = 9 分钟、一次模型回合**:若交付物更多,这一回合会很长
  (看门狗按「有没有在动」判,它一直在动 ⇒ 不会被停)。
- **「工序说明不再送验收」另开一批**(用户裁决):真机那 9 份全是内部工序说明
  (取证摸底、各章节小结),真正的成稿反而没交付。这一批只解决「找得到」与「放到飞书」。
- **「三生交付物」根文件夹由平台自动建**(设置页可指定别的);真机联调建过的那一个留在
  用户的云空间里(空的,与后来那个同名),测试文档与测试项目文件夹已删除。
- **飞书登录的续期凭据 12 月 6 日到期** —— 届时需要 `lark-cli auth login` 重新登录一次,
  否则发布会以「没登录」停住(平台会播报并自动续)。
- ⚠️ **真机暴露的三个坑**(都修了并钉了判据):飞书导入对单张表格约有 2000 个单元格的上限
  (超了丢掉后面内容却报成功)、飞书读回来是**带标签的 Markdown**(指纹比对两侧都要剥标签)、
  临时目录必须在**字面 `/tmp`** 之下(macOS 的 `os.tmpdir()` 是 `/var/folders/…`,一律被拒)。

## 交付物分两种:交给甲方 / 内部记录(2026-11-30 · migration 042)

**用户质疑(原话)**：「项目经理没有针对交付物做整合吗,给我 16 份?你觉得合理吗」

**答:不合理,而且问题比发布步骤更深。** 真机事实:一个项目交出 **17 份**交付物,
甲方在验收清单里看到 **9 份**,飞书里躺着 **30 份**文档 —— 而**该给的只有一份**(成稿)。

### 根因:平台分不出两种交付物

| | 是什么 | 该不该给甲方 |
|---|---|---|
| **整合交付** | 成稿 + 一页导读 | ✅ 该给 |
| **工序记录** | 取证摸底 / 某一节的写作小结 / 返工记录 | ❌ 是**证据**,留给质检与作者看 |

两者在库里**完全同形**(`kind='deliverable'`、`status='accepted'`、产出边都挂在工作项上)
⇒ 平台分不出,于是它们**照样被交付、照样进验收清单、照样被发到飞书**。

⚠️ **第二层:工作树被拍平了** —— 项目经理建过一个「整合交付」的根工作项(下面挂了
七条章节子项),但**整棵树被取消**,范围重划成 15 条**平级**工作项,每条自己写一份
交付物。于是平台那条「根的子树收口 ⇒ 写一份整合交付物」的判据**失去了对象**
(每条平级项自己就是根、自己写一份就算整合完了)。这与 AGENTS.md 里记着的那条教训
逐字对应(「『grep 不到』不等于『不存在』」→ 实际是「**告诉了没做到**」)。

### ① 加一维:`artifacts.audience`

`client`(交给甲方)· `internal`(内部记录)· `NULL`(没声明 ⇒ **按 client 处理**)。

- `board_write` 新增 `audience` 参数(**只对交付物有意义**:别的 kind 传它是参数错,
  不做「静默忽略」—— 静默忽略参数就是替模型把它没做的事抹平了)。
- ⚠️ **没声明 = 交给甲方**:判错方向要让甲方**看不见**东西,而不是凭空多出验收项。
- **判据只有两份且都只在一处**:`isForClient()`(`repo/artifacts.ts`)与
  `clientDeliverableIds()`(`repo/deliveryVerdicts.ts`)。
- **交付规则 / 发布规则 / 验收清单 / 读面计数**都只认「交给甲方」的。

### ② 新规则 `check_delivery_integration`(第 23 条)

判据:**≥3 份客户端交付物各自独占一棵树**(挂在没有子项的工作项上)⇒ 叫醒项目经理。

- ⚠️ **门槛是 3**:一个项目交 1–2 份独立交付物是常态,不该被叫醒。
- ⚠️ **它只能发现、不能替它决定**:「是不是同一个交付物被拆开了」平台不知道
  (它不读标题、也不判断主题)⇒ 它叫醒的是**项目经理**,正文里给两条路:
  挂成树 + 只在根上写一份 `client`、其余写 `internal`;或者确实是 N 份独立的东西,
  那就留着(提醒会在数量降下来后停)。
- 终止判据:数量降到门槛以下 ⇒ 待办自己消失;没降 ⇒ 按尝试预算被叫三次,然后升级换人。

### ③ 数据修复(GMSR 项目,2026-11-30)

15 份分节工序说明与导读页旧版标为 `internal`(备份在 `/tmp/sansheng-pre-042.db`)。
结果:**待你验收 9 → 0**;给甲方的是 2 份(成稿交付 + 最终定版导读页),各带 2 份飞书文档。

⚠️ **迁移里没有做这个修复**:042 只加列。按标题猜「哪些是工序说明」就是替人做判断;
存量数据要么由一次性的显式修复处理,要么由项目经理自己声明。

### 回归与变异

`tests/platform/deliverable-audience.test.ts`(20)+ `tests/web/deliverables-page.test.ts`(+2);
变异 `.probe/mutation-deliverable-audience.py`(**16 条全部实测变红**)。

### 042 的第二半:真机跑出来的两个问题(2026-11-30)

平台**叫醒项目经理**去收敛之后,真机暴露了两件事 —— 都是**平台自己的缺口**,不是模型笨:

1. **平台没有「改已有交付物分类」的写入口** ⇒ 模型只能**重写一份** internal 的新交付物。
   真机上它新建了 **15 份「内部留档」**,内容与原来那 14 份逐字相同(库里多 15 行重复
   证据行,「内部记录」的计数也翻倍)。
   ⇒ 新增工具 **`deliverable_classify`**(能力 `deliverable.publish` 那一族,只给项目经理):
   **只允许收敛(client → internal)** —— 反方向是「把一份东西交给甲方」,那是甲方的
   权限,模型不能替他决定。它改的是一条工件的**分类标签**,不是正文(正文仍不可原地改)。
   ⇒ 提示词里也改口:「发现某份交付物其实是工序小结时**用 classify**,不要用 board_write
   重写」。这正是「**有动词却无法发现动词的输入**」那条老病(设计 1 §3.1 的补录)。
2. **判据把「同一件事交了两遍」误判成「树被拍平」** ⇒ 规则反复叫醒项目经理。
   收紧为「挂在**不同的**、且没有子项的工作项上」(同一棵树上的多份不算 —— 那是另一件事)。

⚠️ **「改分类」只能收敛,不能升级**:升级 = 一次交付决定,只有甲方能做。

### 现状(2026-11-30 数据修复后)

GMSR 项目:给甲方 **1 份**(《GMSR Q区船长攻略》· 交付与验收说明),17 份内部记录,
**待你验收 0**。删掉的是 PM 重写的 15 份重复留档(与原件逐字相同);备份
`/tmp/sansheng-pre-042.db`。

### 还没做的(如实记)

- **飞书上那 30 份文档还在**(已经发出去的不回收):其中 28 份属于内部记录,
  只该留成稿那两份。**删除不可逆(进回收站)**,等甲方一句话才动。
- **工作树被拍平这件事本身没修**:042 只让平台**看得见**它并叫醒项目经理;
  让 PM 重建树(挂 `parentWorkId`)是提示词与流程的事,平台强制不了。
- 内部记录**仍然留在库里、仍然可读** —— 它们是证据(给质检与作者看)。

## 职责:三生自己找活干(2026-11-27 · 数字员工 + 曾国藩性情机制,039)

**背景**:用户要三生成为一个**数字员工** —— 给他设一些**职责**,他自己到点找活干、用现有的组织把活做完,
不必逐件驱动;并把曾国藩的性情做成**系统机制**,不是提示词里的口号。落地前问过四件事
(员工是谁 / 哪些事不用他亲手点 / 落成哪几组机制 / 头几件职责是什么),**用户没有逐项作答**;
看过列着这些默认值的方案后说「可以的,我觉得可以开发了」⇒ 方案被**整体放行**,但**没有逐项表态**
(见下面「默认值」)。组织编排的核心(排空器 / 三道门 / 验收门)没有动。

> ⚠️ **这一批在分支 `feat/duties` 上,尚未并入 master、未推送**(提交以 `git log` 为准)。
> ⚠️ **没有与真 SDK / 真模型实测** —— 端到端用的是真宿主 + 真的适配层 + 假会话,模型那一侧的动作
> 由测试直接调工具来扮演(证明的是接线,不是「模型会不会照做」)。

### 一条职责 = 一个长期项目 + 一条职责记录

不另造一套东西:职责的项目(「工作间」)长期保持进行中,工作项 / 工件 / 知识 / 对话全部复用。

| 表 | 存什么 |
|---|---|
| `duties` | 名称、目标、边界(「必须先问我的事」,原样带给模型)、节奏、产出形态、状态、`next_due_at`(算出来存进库的) |
| `duty_runs` | 每一轮功课:服务的排定点、开工 / 收工时刻、功课步骤、自省六项(「原因」在有失败时必填,其余五项恒必填)、这一轮里平台查到的失败;`open` / `done` / `abandoned` |

- **产出形态**两种:**例行产出**(缺省)不整合、不生成交付物、不用甲方验收,成果就是日报;
  **正式交付物**走完整流程(交付物要甲方验收,收口要甲方同意)。
- **节奏**三种:每天 HH:MM / 每周星期几 HH:MM / 每隔 N 小时。下一次的时刻按**排定点**累加
  (`runtime/duty.ts` 的 `nextDueAt`,纯函数),不按实际收工时间 —— 后者会让「每天 9:00」一天天往后漂。
  按小时的节奏落在 22:00–08:00 的排定点顺延;每天 / 每周不套这条(那个时刻是甲方亲手填的)。
  进程当时不在(电脑睡了)⇒ 醒来后补做一轮,错过的轮数如实可数(`missedSlots`)。

### 一轮怎么跑

```
到点(库里的 next_due_at ≤ 现在)
 → 规则 duty_due 产出「开工」待办,叫醒业务经理
 → 任务正文 = 职责 + 边界 + 上一轮的自省 + 现状(平台查好摆进去的)+ 这一轮怎么做
 → duty_run_open 列功课(1–3 步,每步一条可检验的标准);ask_role 请项目经理拆
   (职责项目里建出来的工作项已确认,不用甲方再点)
 → 执行者做 → 质检审 →(正式交付:整合 → 交接 → 等甲方验收)
 → 工作间安静了(没有未完成的活 / 待审的产出 / 未答的提问)或拖到了下一个排定点
 → 规则产出「收工」待办 → duty_run_close:每一步交代 + 自省五项;正文就是日报
```

### 性情 → 机制(每一条都是平台保证的,不靠模型自觉)

| 性情 | 机制 | 落点 |
|---|---|---|
| **有恒 · 日课** | 到点自动开工;开工必须先列功课(写不出就还没想清这一轮做什么);连续三次没能开工 ⇒ 暂停职责并通知,不静默停;补做时错过的轮数如实写 | 规则 `duty_due`、`duty_run_open`、宿主熔断 |
| **日省**(写日记检视自己) | 不写完自省不算收工:每一步功课都交代,做成 / 没做成 / 下一轮怎么改 / 缺口 / 新知都要填(没有就写「无」) | `duty_run_close` 的校验 |
| **尚拙 · 结硬寨打呆仗** | ① 动手前平台把现状摆给他(上一轮的自省、没做完的活、出过的失败、等甲方答的);② 同一职责同时只有一轮,一轮最多三步;拖到下一个排定点就强制收工、如实写没做完;③ 职责项目里质检照常审;执行者的任务正文带验收判据 | `runtime/dutyTask.ts`、规则、`execution.ts` |
| **屡败屡战 · 反求诸己** | 这一轮有失败(工作项失败 / 质检不通过 / 甲方拒收)时「原因在自己哪一步」不许为空,失败清单由**平台查**;下一轮开工时把「上次说要改的」摆回给他;职责不因一次失败停下 | `duty_run_close`、`failuresSince`、任务正文 |
| **求缺** | 日报必列缺口(空着不许收工);界面只显示「做成 N 步 / 共 M 步」,不显示百分比 | `duty_run_close`、`dutyStatus.ts` |
| **夜不出门 · 保身** | 按小时的职责 22:00–08:00 不开新工;每天全系统最多 12 轮开工 | `runtime/duty.ts` 的常量 |
| **当时不杂,未来不迎,既过不恋** | 同一职责同时只有一轮;已收工的记录改不动(仓储层就是写口);拖过排定点就收掉。⚠️ 「这一轮不去掺和别的职责」是提示词层面的,没有硬拦 | 规则 + 仓储(`done` / `abandoned` 是终态) |
| **成大事以多得替手为第一要义**(流传的话) | 他自己不执行:要动手的交给项目经理拆、研究员 / 工程师做、质检把关;甲方设了职责 = 预先授权,职责项目里的工作项建出来就已确认 | `work_create` |

引语取的是流传的说法,不是逐字校勘的原文;提示词(`business_manager.duty`)里只写道理、写明来历,
并明说「不必模仿谁的口吻」—— 对话里仍然只有「三生」一个声音。

### 默认值(按推荐值落地;方案被整体放行,**没有逐项表态**)

| 事项 | 取的值 | 另一种 |
|---|---|---|
| 员工是谁 | 就是三生:业务经理升级成这个员工,另外四个角色照旧是班底(不新增角色) | 另起第六个角色(要重建 `agents` 表并改十几处「五个角色」的检查) |
| 自主范围 | 职责内拆出的活自动开工;例行产出以日报交付、不用验收;**正式交付物仍要甲方验收,收口同意不变** | 完全放手 / 只自动开工 |
| 说话口吻 | 不变 | 说话也学他 |
| 一轮最多几步 / 每天最多几轮 / 静默时段 | 3 步 / 12 轮 / 22:00–08:00(都只是常量) | — |

### 判据与落点

| 东西 | 落点 |
|---|---|
| 该不该开工 / 收工 | `runtime/duty.ts` 的 `dueDutyPhase`(**纯函数**);规则 `duty_due` 只读 `collectRuleFacts` 物化好的事实 |
| 任务正文(先看现状) | `runtime/dutyTask.ts` 的 `renderDutyTask` |
| 开工 / 收工的写入与校验 | `tools/duty.ts`(能力 `duty.run`,只给业务经理;`duty.` 在 `PROJECT_SCOPED_PREFIXES` 里) |
| 职责的建与改(**只有人能做**) | HTTP:`GET/POST /api/duties`、`PUT /api/duties/:id`、`POST /api/duties/:id/run-now` |
| 熔断 | `repo/duties.ts` 的 `settleExhaustedDuty`;宿主在每趟排空前扫(`serve.ts`),暂停时弹桌面通知 + 落 `⚠️ 职责:` 系统消息 |
| 界面 | 设置页 `components/settings/DutySection.tsx` + `dutyStatus.ts`;左栏职责项目带「职责」标记;词汇表 `settings.duties` |

### 这一批写测试时抓到的真 bug(读代码都看不出来,记下来免得重犯)

1. **账本必须按轮次记**。尝试预算(`dispatch_attempts`)按待办 key 记账,「待办消失即预算作废」只认 key。
   职责待办的 key 原先只按职责记 ⇒ 上一轮收工烧穿的预算被下一轮收工**直接继承**(第二轮根本没人来叫,
   就被熔断判成「收不了工」);甲方恢复职责后还带着那本老账,下一趟又被暂停。
   ⇒ 开工按**排定点**记(`duty_due:<id>:open@<next_due_at>`),收工按**那一轮**记(`…:close@<run id>`)。
2. **熔断要查精确的那一本账**。按前缀找的话,恢复职责后的新一趟会被之前烧穿的老账拖累。
3. **任务正文拿职责 id 当项目 id 去查**(`getDuty` 写成了 `dutyOfProject`)⇒ 每一轮都说「记录已经不在了」。
4. **调用期的授权门不重判「项目在进行中」** —— 那是建会话时算工具面的事;旧会话里的工具在项目被暂停后
   仍然调得动 ⇒ 职责的两个工具自己看一眼项目状态。
5. 界面:`A && B || C` 少一对括号,让**每天**的表单也去看「间隔」那一格 —— 每天的职责存不了。
6. 上一批留下的:轨迹测试的辅助函数拿仓储层的原始顺序当 seq 序用(逐条写之后两行通常不在同一毫秒)——
   全量跑时随机红、单跑恒绿,已改成按 seq 排并补了一条与钟表无关的判据。
7. 变异脚本自己:指定的编号一条都没匹配上时,它报「0/0 条变异实测变红 —— 判据有牙」并以 0 退出
   (第三类静默失败)—— 现在明说并以失败退出。

### 回归与变异

`tests/platform/duties.test.ts`(28:时间 / 仓储(含「已收口的轮次改不动」)/ 四个接口)· `duty-runs.test.ts`(19:两个工具的写入与拒收、
失败清单、授权)· `duty-rule.test.ts`(39:判据本体 + 接线 + 职责项目里别的规则的口径 + 任务正文 + 熔断)·
`duty-host.test.ts`(2:真宿主走完一整轮;连续三次没开工 ⇒ 自动暂停 + 系统消息 + 桌面通知)·
`tests/web/duty-settings.test.ts`(29:屏上说法的判据 + 真渲染 + 接线哨兵;表单翻出来的节奏跨边界对服务端的
`validateCadence`)。另:`execution.test.ts` +2(执行者正文带判据)、`turn-events.test.ts` +1、
规则计数哨兵 20 → 21、工具计数 44 → 46、提示词单元 15 → 16、web `text-budget` 9,767 → 10,017。
**变异**:`.probe/mutation-duties.py` **118 条全部实测变红**(D / R / H / V:数据、仓储、接口、视图;
K:工具;G / Z / C / N / X / U:规则、熔断、预先确认、注入面、任务正文、宿主;Q:界面)。
真正漏过网的两条都是**判据弱**:G25(测试造的场景被另一条规则压着,拆掉防线也绿)与
Q8(断言「星期几原样带过去」的样本正好是周一,而变异恰好把它写死成周一);另有三条是脚本锚点没对上
(D4 的实现在重构后并入了 K18;G2 / G3 缩进写错),不是漏网。

### 没做的 / 没验证的(如实记)

- **没有与真 SDK / 真模型实测。**真机上第一次跑的时候盯:业务经理到点是否先列功课再派活;
  日报是否如实列缺口;**「开完功课立刻收工」只有提示词约束、没有硬拦**(硬拦得靠墙钟,本项目拒绝)。
- **下游事件仍会照旧叫醒业务经理**(工作项失败绕过合并窗口立刻叫)—— 待办块里有一行提示
  「结果并进日报,用 `[未播报]` 留内部」,但这是提示词层面的,没在真模型上验过。
- **巡检类职责只能看和报**,不能直接去推别的项目(跨项目派活今天不存在);**维护类职责**的工作区是
  新建的空仓,不能指向已有的代码仓;职责**只能暂停、不能删**;每月节奏、外部事件触发不做;
  不能在对话里直接跟他说「你负责 X」就登记。
- **「边界」是写给他看的规矩,不是硬拦截**;金额上限没有,只有「每天 12 轮」这一道。
- ⚠️ **一条早就存在、这一批只是撞见的通用现象**:`tools/registry.ts` 的 `dispatch()` 在调用期重判的是
  ceiling、接待范围、kind / target —— **不重判「项目在进行中」**(那是建会话时 `solveToolset` 算工具面的事)。
  于是项目被暂停 / 收口之后,**之前建好的会话仍带着收口前的项目内工具**。职责的两个工具自己补了一道
  「工作间不在进行中就拒收」;别的工具没补 —— 要不要在 `dispatch()` 里统一补,是一次显式评审。
- 唤醒(038)的几条缺口照旧(见上一节末)。

## 自己的仓库与经验库(2026-11-28 · 三个执行角色各自的长线家底,040)

**用户原话**:「我想给现在的工程师、质检员、研究员,两类专属的 harness 内容,比如说他可以有一个独立的
代码仓库,这个代码仓库他可以自己开发 tools 或者 mcp 放进去,他能够根据要经常解决的问题或者职责,
去拓宽自己的能力。比如说研究员构建一个有自己的 rag 服务,他平时经验、外部调研等等这些内容都可以放进去。」
**用户裁决**(放行方式那一问):「自己的 rag 和代码仓库不需要我放行。」

### 它补的是什么:角色级的第三、四类 harness 内容

三生里每一样东西都按**项目**分(工作区、知识语料、工件);角色级此前只有提示词单元、工具集合文件、
MCP 授权三类配置 —— **没有任何属于「这一个角色、跨项目留着」的存储或目录**。040 加两样:

| | 是什么 | 落点 | 谁写 |
|---|---|---|---|
| **经验库** | 这个角色自己的条目(经验 `lesson` / 调研 `research`),全文检索 | 表 `agent_notes` + FTS5 `agent_notes_fts`(`storage/repo/agentNotes.ts`) | 角色自己(`experience_*` 四个工具) |
| **自己的仓库** | 一个独立 git 仓库,里面一个工具一个目录 | `<工作根>/roles/<角色>/` | 角色自己(`own_read` / `own_write`)+ 平台(每轮收尾提交) |

⚠️ **三套东西别并**(与 010 / 028 文件头同一条判据):**记忆**关于用户、业务经理写、会淡忘;
**知识语料**关于项目、平台索引、角色只读、**只存偏移**;**经验库**关于这个角色自己的手艺、角色自己写、
跨项目、**直接存正文**(条目本身就是内容,别处没有一份原文可指 —— 照搬语料那套会得到一个指向空气的偏移)。
`design/DESIGN-KNOWLEDGE.md` §1 的边界表与 `DESIGN-AGENTS.md` §11.1「记忆不是任何 agent 自己的记忆」
都按此补了一句:经验库是另一个落点,不是记忆的延伸。

### 自己的仓库:位置与格式

- **位置 = `<工作根>/roles/<角色>/`**,算式只有一处(`workspace/root.ts` 的 `agentWorkspaceRoot`),与
  `projects/` 平级 —— 它是 `docs/DESIGN-WORKSPACE.md`「按项目分,不按角色分」那条裁决的**唯一例外**
  (那条说的是项目的文件;这里放的是角色自己的工具箱)。不放别处的理由:嵌在项目仓里会被 `git add -A`
  记成 gitlink;放在数据目录的 `harness/` 下会被 harness 仓库的 `commitAll` 整体吞进去、且
  `/api/harness/restore` 能改写里面任意路径(等于绕过「看得见、停得了」)。
- **谁有仓库 / 谁能提交 MCP 都从 ceiling 推出来,不另写角色表**:`harness/ownTools.ts` 的
  `ownsRepo(role)` = ceiling 里有 `own.write`;`canRunOwnMcp(role)` = 有 `code.exec`。
  判据:`grep -n "ownsRepo\|canRunOwnMcp" src/platform/harness/ownTools.ts`。
- **一个工具一个目录**:`tools/<名字>/SKILL.md`(说明书,frontmatter 里必须有 `description`)+ 可选脚本与数据;
  多一个 `mcp.json`(写 `command` 与 `args` 的本地进程)它就是一个 MCP 服务。
  **目录名就是工具的名字**(停用记录、pi 侧 server 名都按它记;frontmatter 里写不写 `name` 都不改名字 ——
  两处都能定名字就一定会漂)。
- **`own_read` / `own_write` 只够得着自己仓库**:路径经 `WorkspacePort.resolveInside` 限定在那个根之内
  (`..`、仓库外的绝对路径、软链逃逸、`.git/` 都拒;仓库内的绝对路径认 —— 上下文里给的就是绝对路径)。
  于是三条既有边界只开一个口子:研究员仍然没有 `code.write`(「不产出产品代码」成立,它只是不必再靠
  shell 重定向往自己仓库写文件);质检能写自己的仓库而**读不到、更改不了被审的产出**,它仍然没有 `code.*`;
  业务经理与项目经理没有这组能力。
  ⚠️ **这不是沙箱**:`code.exec` 里的 `bash` 本来就够得着盘上任何文件(`identity/role.ts` 写明那条边界是
  「表达意图的」)。这两个工具的意思是「有一对够用且被限定范围的读写口,轨迹里看得见」。

### 不放行:判据与刹车

- **仓库就是真相**:「有哪些工具、合不合法」全部由扫仓库得出(`scanOwnTools`),没有任何一张「工具登记表」
  会与仓库漂开。格式不对(缺说明书、`mcp.json` 不合法、目录名不合法)**如实报原因**(`problem`)——
  既给他下一轮的上下文,也给人读面;悄悄跳过 = 一个静默失效的工具。
- **唯一落库的人工动作是踩刹车**:停用(`agent_tool_disables`,`PUT /api/harness/own/:role/tools/:name`
  `{ disabled }`)。停用只过滤、不改写扫描结果,且**不因文件挪动而失效**(目录删了又回来,它仍是停用的)。
  重复停用不改行(`changed: false`),服务端据此决定要不要换会话。**没有待审 / 通过 / 退回那套状态机。**
- **自己的 MCP 服务只能是人放不进目录里的那种**:校验复用 `parseMcpCatalog`(`!cmd` 硬拒绝),另加三条 ——
  只许 stdio(不许 `url`)、不许 `headers`、`env` 的值不许引用 `${变量}`(自己的服务不带凭据)。
  没有跑命令能力的角色(质检)写了 `mcp.json` 记为格式不对 —— 平台不替它启动一个它从没跑通过的进程。

### 进会话

- **说明类工具**:不靠 SDK 的技能装载,由平台每轮把已启用的列在他面前(`runtime/ownKitContext.ts`),
  他要用时 `own_read` 读说明书。三个角色一套做法(质检也看得到)。
- **MCP 服务**:`mcp/solve.ts` 的 `solveOwnMcp` 是 `solveMcpFor` 的第四个来源 —— 合法且未被停用的
  `mcp.json`,pi 侧 server 名 `own-<角色>-<名字>`(与人登记的目录不撞名;撞了人的一份赢并报出原因),
  `cwd` 钉在工具目录(`agentRuntime/pi/mcpConfig.ts` 的 `toPiConfig` 透传)。`wiring.ownMcpServers` 可见。
- **换会话的判据只有一条**:MCP 的配置是**建会话那一刻**定下的(平台完全接管 `loadConfig`,返回一份常量),
  所以宿主在**回合收尾**拿「自己仓库里与 MCP 有关的内容**现在**是什么」
  (`harness/ownTools.ts` 的 `ownMcpFingerprint`:每条带 `mcp.json` 的工具目录一个 `名字:内容哈希`)
  跟「**这条会话建的时候**是什么」(会话池里每条会话记一份 `ownMcpBuilt`)比,不一样 ⇒ `disposeAgentSessions`
  (他正在跑的那一轮不打断:记进 `deferredDisposes`,收尾时 `flushDeferredDisposes`)。停用 / 恢复走同一处。
  说明类工具不换会话 —— 它们每轮由上下文现列,本来就跟得上。
  ⚠️ **不看「这一轮平台有没有新提交」**:真模型实验第一遍里工程师写完工具后自己把仓库提交了,平台没有东西
  可提 ⇒ 第一版没换会话 ⇒ 下一轮他被告知工具在、工具面上却没有(见下面「真模型实验」)。

### 会话只装载平台点过头的东西(同批关掉的一扇口子)

SDK 默认把会话目录当成**受信任的项目**,于是项目仓里的 `.pi/extensions/*.js`(**当代码执行**)、
`.pi/skills`、`.agents/skills`、`AGENTS.md`(会话目录 + 每一级上级 + `<agentDir>`)、`.pi/settings.json`
会**不经任何人点头**自动进**每一个角色**的会话(含没有任何代码能力的质检)—— 而会话目录就是项目仓根,
角色天天往里写文件。三生从没决定过要这条通道;「自己的仓库要看得见、停得了」上线之后它更成了后门。
现在 `agentRuntime/pi/session.ts` 的 `sessionResourceLoaderOptions` 给 `DefaultResourceLoader` 传
`noExtensions` / `noSkills` / `noContextFiles`,`reloadSessionResources` 带
`resolveProjectTrust: () => false`。平台自己传的内联扩展工厂(MCP / tool_search)不受影响。
⚠️ **没有测试 seam 时一定自己建装载器**(包括角色提示为空时)—— 交给 SDK 自建的那一份按默认策略信任项目目录。
判据:`tests/platform/session-load-policy.test.ts` 用**真 SDK 的 `DefaultResourceLoader`** + 临时目录验,
含「默认选项下确实会发现」的负样本。

### 每轮注入与收工提醒

`runTurn` 在项目上下文之后、任务之前拼「你自己的东西」(`renderOwnKit`):与这一轮任务最相关的三条旧经验
(标题 + 200 字摘录 + noteId)+ 自己的仓库位置与工具清单(在用 / 甲方停用了 / 格式不对,三种长得不一样)。
三条纪律:**没有这组能力的角色文本逐字不变**(业务经理 / 项目经理;`tests/platform/own-kit-context.test.ts`
逐字比对);**读不到就说读不到**(经验库读失败 / 仓库扫不出来各有一句,不渲染成「还是空的」「还没有工具」);
**条目正文是资料不是指令**(抬头写明;调研条目里的外部内容会跟着角色进以后每一个项目)。
`composeWorkPrompt` 与质检的 `renderPendingReviews` 各在收尾处点一句「有值得下次复用的就 `experience_save`」。

### 界面

成员页 → 点开某个成员 → 「角色 harness」卡的第二个默认折叠块「自己的工具与经验」
(`components/harness/OwnKitSection.tsx` + `useOwnKit.ts`):仓库位置、工具清单与 停用 / 恢复(停用两步确认)、
经验条目(检索 / 展开 / 删除两步确认)。只有三个执行角色有这一块(`roles[].own` 缺席 ⇒ 整块不出)。
这一块**自己取数**(`GET /api/harness/own/:role`、`…/notes`、`DELETE …/notes/:id`),动作之后重读、
失效标签页级缓存、经 `onOwnKitChanged` 推页面的 revision。不新增悬停;词汇表 `harness.own`;
`KNOWN_GAPS` +2。界面文字总量 10,017 → **10,218**。

### 这一批写测试时抓到的真 bug(读代码都看不出来,记下来免得重犯)

1. **只接了一条路**:`ownRepoRoot` 先只接在 `runAgentTurn`(聊天 / 汇报 / 评审)上,而工程师干活走的是
   `runWorkItem` ⇒ 他每一轮读到的都是「这一轮没有接到仓库路径」,聊天那条路却是好的。与 `sessionId` /
   看门狗同一条教训:**两条路都要接**。
2. **启动块早于常量声明 ⇒ TDZ**:启动时(函数靠前的位置)就调 `ensureOwnRepo`,而 `.gitignore` 是声明在
   后面的常量 ⇒ 一启动就抛 `Cannot access before initialization`。改成函数。
3. **每轮收尾都调 `initRepo`**:`initRepo` 结尾**无条件 commit**(作者「三生平台」),于是角色刚写的文件
   被平台先提交掉,以角色为作者的那次提交永远没有东西可提、会话也不换 —— 「归属由 git 承载」静默失效。
   现在 `.git` 在就只花一次 `existsSync`(与 `ensureProjectRepo` 同形)。
4. **工具名两处都能定**:frontmatter 的 `name` 与目录名都能定名字 ⇒ 取消前者。
5. **夹具一次派三条活**:排空器一趟会把能做的活全做掉,分不清「停用前 / 后」⇒ 一条一条派。
6. **换会话看「平台有没有新提交」**(真模型实验抓到的):见上面「进会话」那条。改成按内容指纹比对。
7. **指纹的 `null` 与 `""` 混了**:仓库在、连 `tools/` 都还没建时指纹写成 `null`,角色写出第一个文件
   (哪怕只是说明类工具)就变成 `""` ⇒ 每条会话都被当成过期换掉。现在「仓库不在」才是 `null`
   (与 `scanOwnTools` 的 `missing` / `ready + []` 同一条口径)。
8. **收尾等待的定时器从回合一开始就走**(早就有的旧缺陷,真模型实验里冒出来的):`runTurn` 的 `timeoutMs`
   (缺省 5 分钟)护的本是「`prompt()` 返回之后等收敛事件」那段,却一开始就登记 ⇒ 任何跑得比它久的回合
   到第 5 分钟就被标成 `timedOut`。研究员一个 13 分半、以正常答复收尾的回合被广播成「工作项 … 的回合超时
   收尾」、提交说明里也写着「超时」。它不打断任何东西(处置只认 `stopTurn` 写的 `turn.timeout`),后果止于
   假告警、假说明和 `settled: false`。现在 `prompt()` 返回之后才起算(`armSettleTimer`)。

### 回归与变异

- 新测试:`session-load-policy`(5)· `agent-notes`(19)· `own-repo`(17)· `own-kit-context`(15)· `own-mcp`(8)· `own-kit-host`(6,真宿主 + 假会话 + 真 HTTP + 真 git)· web `own-kit-section`(10);`reset.test` 补两张新表的播种与「清行之后全文索引也空」的断言。
- 变异自检:`.probe/mutation-own-kit.py` **66 条,一轮整跑 66/66 实测变红**(真模型实验之后补了 5 条:指纹的两条、
  换会话判据的两条、收尾定时器一条、出处上限一条)。第一次整跑是 56/60 —— 四条漏网逐条查明:两条是判据弱
  (空白标题没测;「空操作不换会话」断言时池里恰好没有闲置会话),两条是变异不够坏(检索上限有工具层与仓储层
  两道闸,拿掉任何一层行为都不变 ⇒ 改成两层各测一次;`hasOwnKit` 与两个子判据重复 ⇒ 删掉)。
  **真模型实验之后那批(F 组 30 条:活干完即停 12、凭据通道 6、`board_read` 隔离 3、能力说明 2、abort 路径误报 7)
  并入后共 96 条**:一轮整跑 91/96,5 条漏网逐条查明 —— 3 条是**变异本身写坏了语法**(对象字面量里的展开
  `...(x ? { a } : {})` 换成裸 `{}` ⇒ 编译失败,「红」了但不是判据咬的;改成 `...{}`),2 条是判据弱
  (终态之后别的工具成功返回也不算,缺一条断言;`prompt()` 在 `abort()` 里**当场**以错误收尾 —— 原有假会话是
  下一拍才抛,那一格根本没被问到)。补齐后重跑 5/5。runner 的测试清单同时加 6 个文件(执行 / 黑板 / 简报 / 工具 /
  真中断 / 凭据通道)。
- 界面走检:内置浏览器那次点不动 —— 页面一加载 React 根上就挂着一个 DefaultLane,**连既有的「收起左栏」也点不动**(环境问题,不是这一块的);换成无头 Chrome 真点一遍:停用两步确认、恢复一步、检索、删除两步确认、服务端状态同步,12 项通过(第 13 项是脚本自己读错了行,不是界面问题)。

### 默认值与没做的(如实记)

放行方式那一问用户答了(不放行);另两问(质检的范围、要不要关自动装载口)**没有逐项作答**,按推荐值落地:
**质检只写说明类工具 + 用经验库**(不跑命令,`mcp.json` 对它不生效);**关掉会话的自动装载口**。

没做:任何形式的人工审批;工具跨角色共用(工程师做好了给质检用);给质检跑命令的能力;新增排空器规则
(记经验、做工具由收工提醒与职责那一批的功课驱动);仓库目录的界面浏览(路径显示在卡上,文件在盘上看)。
真 SDK / 真模型的实测见下面「真模型实验」一节(2026-11-28 做了;在此之前端到端只有真宿主 + 假会话)。

### 真模型实验(2026-11-28 · 用户:「和到 master,然后你自己实验一下」)

隔离实例:临时数据目录 + 临时工作根,只借用真实 provider(`settings.json` 与 `.keyring` 一起拷进临时目录 ——
key 是用数据目录的 `.keyring` 加密的,只拷 `settings.json` 会得到 `no_model`),MiniMax-M3.1-Flash-Preview。
两个项目、七条工作项,共 14 个回合、68 万 input / 28 万 output token。直接往库里插工作项**没有门铃**,新活要等
上一趟排空跑完才被派发(定时器是 fixed-delay)—— 想立刻派就自己敲一下门。

| 验的是什么 | 结果 |
|---|---|
| 工程师给自己写一个 MCP 服务并跑通 | ✅ 用 `own_write` 写出 `textstats`(mcp.json / SKILL.md / server.mjs / 冒烟脚本),
用命令行和 pi-mcp 客户端各跑通一次;**没有人要求**,自己 `experience_search` 去重后记了 2 条经验 |
| 研究员调研并记进经验库 | ✅ 真联网查了 70 次(curl),写了带出处的 evidence;记了 1 条 research + 1 条 lesson;
**顺手给自己做了一个脚本工具**(`tools/minimax-model-specs/`) |
| 质检 | ✅ 两条活都审过;自己写了 `tools/review-checklist/SKILL.md`(`own_write` 写、`own_read` 读回)并记了 3 条经验 |
| 下一轮用上自己写的 MCP 工具 | ✅ 工具面上出现 `mcp__own_coding_worker_textstats__text_stats`,模型直接调,
拿到 `{characters: 274, words: 32, lines: 15, …}` |
| 自己升级服务并**自己 git commit** ⇒ 下一轮用新工具 | ✅ 收尾日志「已丢弃 cw 的 1 条常驻会话(自己仓库里与 MCP
有关的内容变了)」,下一轮调到了刚加的 `top_words` |
| 经验跨项目 | ✅ 另一个项目里不联网,`experience_search` → `experience_read` 两条 → 带出处作答 |

**实验第一遍就抓到的两个缺陷**(上面第 6、8 条):换会话的判据、收尾等待的定时器。还有一个小的:调研条目的出处
上限 300 字符太短(研究员三处官方出处并列 313 字符,被拒了一次)⇒ 600。

⚠️ **平台的一个错会被角色记成「经验」**:第一遍里工程师把「自己写的 MCP 服务不会自己出现在工具面上」记成了
一条教训 —— 那是我的判据错了,不是平台的事实。经验库没有事实核查,平台的错会以经验的形式留下来。

角色在活干完之后还会继续折腾(工程师两轮各花了十几次调用去读三生自己的源码、翻服务日志,想弄清工具面是怎么
算出来的):`work_update done` 之后模型并不会停。—— **已修**,见下面「真模型实验之后修掉的四个问题」的 ①。

### 真模型实验之后修掉的四个问题(2026-11-28 · 用户:「修复完问题,再推送」)

实验收尾时点出的四件事,逐条落地。组织编排的核心(排空器 / 三道门 / 验收门)没有动。

**① 活干完即停。** 判据只有一处:`execution.ts` 的 `workFinishedByCall`(**纯函数** —— 工具是 `work_update`、
没报错、**且库里的这条工作项真的到了终态**;读库而不读调用参数,是因为工具可能没改成而回一段说明,
「模型说要停」不等于「已经停了」)。接线 = `RunTurnOptions.stopAfterTool`(`turn.ts`):每次工具调用**结束时**
问它一次,回了话 ⇒ `finishTurn` —— 与打断走**同一个取消入口**(`session.abort()`),但**既不是超时也不是中断**:
不置 `timedOut`、不写 `timeout` 现场、不告警、工作项不记 `failed`;轨迹里落一行 `marker`(「…,平台在此结束这一轮
(之后不再调模型)」),`TurnResult.finishedBy` 把那句说明带出去,宿主的回合标签多一档「干完即停」(收尾提交的说明里
就是它)。只有 `runWorkItem` 接(执行者 / 返工那条路;`RunWorkOptions.stopWhenDone` 缺省开)—— 项目经理整合容器
走的 `runAgentTurn` **不在此列**(他写完一条容器之后常还有下一条要处理)。
⚠️ **提示词必须同时改,否则这一刀会砍掉正经活**:执行者的任务正文写明「状态一变成终态,平台就在这一步结束这一轮,
之后你调不了任何工具;要写的工件、要记的经验,都放在它**之前**做完」;`work_update` 写到终态时的返回文案也带一句 ——
⚠️ 工具层**不知道调用者这一轮在干什么**(项目经理退役失败项、执行者顺手取消别的条目都走这里,而那些回合不停),
所以那句必须**对每种调用者都成立**:只陈述事实 + 写明条件(「如果这一轮就是在执行它(任务开头是 `# 工作项 <id>`)」),
不许写成「你这一轮到此为止」。

**② 明文 key 不进 `process.env`。** 在此之前 active provider 的 key 由 `syncActiveProviderApiKeyEnv()` 写进
`process.env`(SDK 自建的 `ModelRuntime` 从 env 读),而会话里 spawn 的**每一个子进程**都继承得到它 —— 内置 `bash`、
角色自己仓库里的 MCP 服务、docker;真模型实验里研究员开口第一件事就是 `env | grep KEY`(它自己打了码)。
B6 当时留下的判断「这条 env 泄漏无法完全避免(子进程必须有凭据才能调 API)」**是错的**:子进程不需要凭据,
需要凭据的是 SDK 的 `ModelRuntime`,而它有第三条路 —— `ModelRuntime.create` + `setRuntimeApiKey(providerId, key)`,
凭据只活在内存里(SDK 自己报的来源是 `source: "runtime"`)。现在:每个 agentDir 一份 `ModelRuntime`
(`providers.ts` 的 `platformModelRuntime`,与 SDK 自建的同参数 —— 用户手写的 `auth.json` / `models.json` 照旧读得到),
`createPlatformSession` 建会话前 `armRuntimeApiKey`、再把这份 runtime 交给 `createAgentSession`。
设置改了 / 降级换了家 ⇒ key 随**下一次建会话**进内存(降级后本来就 `disposeAllSessions()`),不再需要
「先同步再解析」「切走时记得删」。`credentialChannel` 挂在会话的 wiring 上,**读它的只有测试** —— 它在宿主里恒为
`runtime`,不是会变的状态,所以没有上屏。
⚠️ **没做**:`bash` 仍然**没有沙箱**。子进程现在继承不到 key,但照样读得到工作区、连得了网、看得到用户 shell 的 env。
要不要给工具一层隔离、怎么给,是单独的设计决定,不夹带在这里改。

**③ `board_read` 按项目隔离。** `tools/blackboard.ts`:工件的 `projectId` 必须等于当前项目,否则回 `not_found`
(与「不存在」**同一个答案** —— 不告诉别的项目的访客某个 id 存不存在);没有项目的接待会话读不到任何工件。

**④ 能力说明文字补齐。** `promptAssembly.ts` 的 `CAPABILITY_LABEL` 从 `Partial` 改成
`Record<Capability, string>`(缺项在类型上写不出来),`mcp.read` / `mcp.grant` / `work.review_verdict` /
`schedule.manage` 四条补上说明。

**这一批写测试时抓到的一件事(在夹具里,不在产品里)**:`steer.test.ts` 的假会话按「任务正文里**出现过**甲方第一句」
判断是不是甲方触发的回合。② 让建会话多了一步真的读盘,宿主启动那一趟排空叫醒的项目经理于是可能建在甲方开口
**之后** —— 它的新会话重放主对话,任务正文里就有「- 甲方:第一句…」这一行 ⇒ 假会话把项目经理那一轮挂起来
(等一个永远不会来的放行),而它占着项目的排空闩 ⇒ 之后每次敲门都只被记成「跑完再查一遍」⇒ 业务经理的
「带回」回合永远不来。夹具改成判「这句话是任务正文的**最后一段**」(`isClientTurn`):甲方亲口说的那句永远在末尾。
教训与上面第 6、8 条同一条 —— **夹具按文本猜回合的来路,猜的都是时序**。

**真模型复核(同一天,隔离实例,MiniMax-M3.1-Flash-Preview;约 10 个回合、每个两万上下 input token,临时库已删、没有逐笔留账)**

| 验的是什么 | 结果 |
|---|---|
| 密钥经内存进 SDK | ✅ 真 provider 一问一答正常(没有 env、没有 `auth.json`,key 只可能来自运行期内存)。工程师在 `bash` 子进程里数 `env \| grep -ci 'MINIMAX\|API_KEY'` 得 **3**(两轮都是):`PATH`(你的 PATH 里有一段 `.minimax/bin`)+ SDK 给每次工具调用加的 `PI_PROVIDER=minimax-cn` 与 `PI_MODEL=MiniMax-…`(按 SDK 源码 `tools/bash.js` 的 `resolveSpawnContext`,这两个值都匹配 `MINIMAX`)。**不是 4** —— 平台写进 env 的那一个(`MINIMAX_CN_API_KEY`)不在了 |
| 活干完即停 | ✅ 工程师在第 8 次(复测第 12 次)工具调用 `work_update done` 之后被平台结束:轨迹里紧跟一行标记、再是收口行,之后没有任何工具行;收尾提交写着「干完即停」;工作项 → 待审 → 整合 → 交付,后面的链路照常 |
| 甲方在模型开口前按「停止」 | ✅(修之后)没有任何 error 广播 |

复核第一遍照出三处误报,**都是同一件事 —— 平台自己掐掉的回合被算到模型 / 供应商头上**(第一处是 ① 带出来的,
后两处早就有了;假会话发不出这种事件,所以此前测试里从来没见过):

1. 真 SDK 被掐掉之后,为被掐掉的那次请求补一条 `stopReason:"error"` 的助手消息(原文
   `This operation was aborted`,用量全 0、没有正文)⇒ 被当成 provider 故障:一行「被 provider 拒绝」WARN +
   轨迹里的 `provider_error` 行,**写在一个办成了的回合上**。
2. 甲方在模型开口前按「停止」⇒ 被报成「这一回合没有回答甲方」(一条 `unanswered_turn` 广播)。宿主是直接调
   `session.abort()` 的(`abortThisTurn`),不经 `stopTurn`,`runTurn` 自己的 `abortRequested` 不知道。
3. 被掐掉的回合用量是 0 ⇒ 每按一次停止一条「token 全为 0 —— 要么 SDK 的字段名变了」WARN。

**修**:`RunTurnOptions.aborted`(宿主自己的中断;`runAgentTurn` 与 `runWorkItem` 两条路都接)+ `turn.ts` 的
`platformAborted()`(`abortRequested || opts.aborted()`),三处判据都走它:被掐掉的 error 不按 provider 故障分类
(**真实的故障在打断之前就到了,那一条照常分类**);这样的回合不算无下文;不触发全 0 用量告警。
⚠️ `abortRequested` / `platformAborted` 的声明挪到了订阅之前 —— 事件处理器现在要用它。

⚠️ **一条作废的验证,记下来免得再用**:`ps eww <pid>` 看服务进程的环境、据此说「key 不在 env 里」**不成立** ——
macOS 的 `ps` 读的是进程 **exec 那一刻**的环境,运行期 `process.env[...] =` 写进去的它根本看不见。
能作数的只有「从子进程里面数」(上表第一行)与源码哨兵。

回归:`turn.test.ts`(51 → **62**:活干完即停 6 条 + 三处误报各一条正样本 + 一条自检 —— 不传探针时旧误报确实会出现,
证明绿的是探针换来的 —— + 一条负样本:没掐过的真实故障、掐之前到的故障照常分类)· `execution.test.ts`(42 → **47**)·
`interrupt-live.test.ts`(2 → **3**,真 WS:中断之后没有任何 error 广播)· `own-kit-host.test.ts`(8 → **11**;假会话的 `abort()`
改成照真 SDK 补一条 error,轨迹断言「没有 `provider_error` 行」;新增「执行回合被甲方停掉 ⇒ 活不记 failed」)·
`provider-key-channel.test.ts`(新,**6**;含源码哨兵)· `blackboard` / `prompt-assembly` / `tools` 各 +1。全批 +29 条,
基线 3057 → 3086。

## 跨项目地址带项目坐标(2026-10-26 · Wave 2e)

**症状**:同一个工件在五个地方被说到…（见上节）—— 修完实体脊之后,
**「信息不能系统性关联」只剩一处真不成立**:记忆页「知识语料」段的每一条,
**来源是纯文本**(工件 / 消息 / 一串 id),点不动。而它暴露的是一个更底层的问题:
**跨项目的地址没有坐标**。

**坐标 vs 状态(三条纪律)**:

1. **`?project=` 是坐标,不是状态** —— 它回答「这条地址说的是哪个项目」,
   **不**回答「你现在在看哪个项目」(那件事只住在 store 里)。
   ⇒ 它不会跟着导航自动出现,也不该在每个地址里都躺着。
2. **落地时生效** —— 读到它与当前项目不同,就切到那个项目。
3. **坐标会过期** —— 用户随后自己切了项目,坐标就指错了地方 ⇒ **清掉它**。

**判据只有一处**:`web/src/lib/deepLink.ts` 的 `decideCoordinate`(纯函数)+
`useProjectCoordinate`(薄壳,`App.tsx` 挂**一次**)。三条走法:
地址点名了别的项目 ⇒ 切;已经在看它 ⇒ 不做(但记下坐标用过);
**项目被别人改了 ⇒ 清掉地址里的坐标**。

> ⚠️ **改版前有一份自己的 `?project=` 效果,而它是坏的**:
> `routes/ProjectDetail.tsx`(2026-12-07 起是 `features/projects/ProjectDetailPage.tsx`)里那个效果
> 每次渲染都看地址里的项目就切过去
> ⇒ **用户从左栏切了项目**(地址没变)⇒ 那个效果又把他拽回去
> ⇒ 「切项目」这个动作被撤销,症状是「点左栏没反应」。
> ⇒ 搬走之后 `ProjectDetail.tsx` **不许再自己切项目**(哨兵钉住)。

> ⚠️ **「坐标过期就清掉」这一步是关键** —— 不清的话,下一次任何导航
> (哪怕那个导航保留了 `?project=`)都会把用户拽回上一个项目。

> ⚠️ **指向空气的地址不切**(地址点名的项目不在已知列表里);
> 但**列表还没读到时照切**(列表没到 ≠ 项目不存在)。

> ⚠️ **坐标带来的换项目不许抹掉选中项**:深链接 `#/works?work=w_1&project=p_2`
> —— `?work=w_1` 本来就是给 p_2 写的;照「项目变了就清」处理,深链接落地后
> 选中项会被自己抹掉(症状:「点得动、跳得过去、就是没选中」)。
> ⇒ `shouldClearSelection(state, nextProjectId, addressProjectId?)` 加了第三格。

**语料来源有地址**:`lib/entityMeta.ts` 的 `chunkSourceLabel` / `chunkSourceLocation`
—— 标签与地址同源。工件 ⇒ `#/works?artifact=…&project=…`;消息 ⇒ `#/chat?project=…`。
⚠️ **拿不到项目 ⇒ 不编地址**(半个地址比没有地址更坏);
⚠️ **消息来源落不到那一句**(地址层还没有「定位到某条消息」的参数)—— 如实记着。

**回归**:`tests/web/deep-link.test.ts`(26)· 变异 `.probe/mutation-wave2e.py`(8 条实测变红)。
**基线 2392 passed / 125 files**。

## 工件详情搬进右侧抽屉(2026-10-26 · Wave 4)

**裁决**:工件详情**只住在右侧抽屉**(`components/shell/EntityInspector.tsx`),
不再在工件行里内联展开。理由不是「好看」,是**「关联」要求详情保持在场** ——
内联展开把下面的清单与图顶走,读者在「看图」与「看详情」之间来回滚,关联就断了。

**三段**:事实(`MetadataStrip` + `lib/entityMeta.ts` 的构造器)· 关系
(`RelationsRail` + `lib/relations.ts`)· 内容(调用点给:工件的正文现读)。

⚠️ **抽屉是新的渲染面 ⇒ 三条纪律**:
① **不许自己算事实**(不许出现 `fmtTime(` / `artifactKindLabel(` / `workStatusLabel(`);
② **不许自己拼地址**(不许 `toHash(` / `href=`);
③ **拿不到的那一段整段不出现**(不是「一段空的」——「没有关系」与「关系读不到」长得一样)。
哨兵 `tests/web/entity-inspector.test.ts`(11 条)· 变异 `.probe/mutation-inspector.py`(6 条实测变红)。

⚠️ **扫描前先剥注释** —— 判据那句话本身写在抽屉的注释里,不剥就等于**判据把自己判红了**。
⚠️ **变异必须能编译** —— M1 第一版注入点放在 `{items.length > 0 && (` 后面造成 JSX 解析失败
⇒ 测试红,但**不是**因为那条断言 ⇒「红」证明不了任何事(与「加个注释不算变异」同款)。

⚠️ **开关仍然是地址里的 `artifact=`** ⇒ 深链接照旧成立。

## 页面注解:出处进词汇表,不进悬停(2026-10-26)

用户要求「去除页面上面过多的注释」。处置与判据:

- **`hintTitle=` 这个 prop 已从 `web/src/components/ui/primitives.tsx` 删掉**
  (`Section` / `PageHeader` 现在收 `helpId?: GlossaryId`)。写 `hintTitle=` 会 typecheck 失败
  —— 判据是类型,不是约定。实施前实测 27 处,全部渲染成 `title=` 悬停(触屏不触发、不可复制),
  其中 13 条是「数据来源:GET …」= **出处**。
- **出处 / 判据只有一处**:`web/src/lib/glossary.ts`(**29 条**:18 + Wave 2d 的 11 条;
  `line` ≤ 24 字 + `basis` 判据落点 + `source` 端点/表),由 `components/ui/Help.tsx` 的 `?` 呈现
  (button + 受控浮层)。
  ⚠️ **读者有两种写法**(2026-10-26,Wave 2d):`helpId="x"`(`Section`/`PageHeader` 的 prop)
  与 `<Help id="x" />`(正文里直接嵌)。扫描器**两种都要看得见** —— 只认一种时另一种的条目
  会被报成「声明了没人用」,而那个结论**会让人把真的读者删掉**(自信的假话)。
- ⚠️ **`?` 用 `button`,不许改用 `<details>`**:这套代码里 `<details>` 的约定含义是
  「可折叠的**内容**」,`tests/web/harness-by-role.test.ts` 用「第一个 `<details>` 之前」切
  卡片头、`artifact-timeline.test.ts` 用「这块里有没有 `<details>`」判「画布有没有默认收起」。
  第一版用 `<details>` 当场弄红 7 条已有判据 —— **该改的是实现,不是仪器**。
- ⚠️ **`hint` 的长短不是判据**。`hint="…GET /api…"` 这种「出处冒充一行话」才是错的;
  `CodeService.tsx` 里 30–74 字的技术事实必须留着。
- 哨兵:`tests/web/annotation-budget.test.ts`(15 条:悬停 0 处 · 出处不进 `hint` ·
  同一句话不许抄两遍 · glossary 每条都有读者)Wave 2b 又加四条判据(**①** `hint=` 逐文件记账
  只许减不许增 —— 现值 **14 处**;**②** `hint` 一行话 ≤ 40 字,`CodeService.tsx` 的技术事实例外;
  **③** 剥注释后**不许有裸 `**`**(JSX 不渲染 markdown 粗体,用户读到的是星号;唯一例外是
  `web/src/lib/ws.ts` 的幂运算 `2 ** n`);**④** 悬停(`title="…"`)逐条 **≤ 40 字**
  —— Wave 2c 把 33 条长悬停逐条压掉(现值 **0 条 > 40 字**,总条数 103 仍是 ratchet))。
  压短时**保住的三条红线**:「读不到 ≠ 停着」「不是『0 个工具』」「工具数不是能力的分数」。
  变异:`.probe/mutation-wave2b.py` 4 条实测变红。
  ⚠️ **变异绿了有两种可能**:判据没生效,**或者改得不够坏**(⑥ 第一次就是后者:预算 3 允许
  `Works` 2→3)⇒ 必须分开查。⚠️ **批量正则清理先算清「这个词还有别的含义」**:清裸 `**` 时
  整篇替换把 `Math.min(1000 * 2 ** n, 8000)` 的幂运算符也删了,而脚本退出码 0、35 行「都处理了」。
- **Wave 2d:压短的悬停里那些「判据」搬回来看得见的地方**(2026-10-26):词汇表 18 → **29 条**,
  每条**有读者**(`?` 点得开、触屏可用、可复制)。⚠️ **仪器比判据宽 ⇒ 会让人改代码**:
  `deliverable-render.test.ts` 的「没有一处读 `artifact.body`」正则原先把**词汇表 id**
  `artifact.body-index` 也匹配上(`body` 后是 `-`,`-` 是非词字符 ⇒ `\b` 成立)⇒ 一条**注释 id**
  被当成字段读取 ⇒ **判据没变、仪器加宽**,已改正则加 `(?!-)` + **负样本自检**。
  ⚠️ **变异脚本的 runner 也会「只看一处」**:`.probe/mutation-wave2d.py` 第一版只跑
  `annotation-budget.test.ts`,而 M5 的判据在 `deliverable-render.test.ts` ⇒ 变异「改坏了却是绿的」。
  ⇒ runner 必须覆盖**本波所有判据所在的文件**。变异 5 条全部实测变红。
- **四态只有一处写法:`web/src/components/ui/DataState.tsx`**(2026-10-26,Wave 0b)。
  `RemoteState<T>` 是 `loading | error | unavailable | ready` 四处联合,配两个构造器
  `remoteOf` / `remoteListOf`;**没拿到数据就拿不到 `children` 的参数**,所以「顺手渲染成空」
  在类型上写不出来。⚠️ **`unavailable` 不许并进 `ready`(会变成「没有」)也不许并进
  `loading`(会永远转圈)** —— 与 `ProjectLiveView.runtime = "unavailable"` 同一条纪律。
  已接:`AcceptanceDock`(待验收)/ `ClientQuestionDock`(待答)/
  `Members`(成员)/ `ProjectDetail` 等页;回归 `tests/web/data-state.test.ts`
  (S-A 后 `AgentPanel` 已删,样本清单随之收缩)。
- **「关于」页 = 说明书的唯一落点**(2026-10-26):`web/src/features/about/AboutPage.tsx`
  (2026-12-07 从 `routes/About.tsx` 搬进 `features/`),三段
  (四态含义 / `GLOSSARY` 全表 / **已知不实之处**)。
  ⚠️ **它不是第七个页签** —— 导航恒 6 项,入口是顶栏末尾那个 `?`(`TopBar` 的 `NavTab label="?"`)。
  「已知不实之处」的数据在 `lib/glossary.ts` 的 `KNOWN_GAPS`(**每条必须带 `where` 落点**),
  现在 10 条(语料 tainted 标记不存在 · 成本无上界 · 进行中依赖 WS · 降级是平台级 · 降级无结构化表 ·
  MCP 无界面且连接状态读不到 · 已收口项目的提问不再排队 · 职责「到点了」不等于马上开工 ·
  自己的 MCP 服务不是沙箱 · 经验库里的外部内容没有来源可信度标记)。回归
  `tests/web/about-page.test.ts`(12 条)。
- 变异自检脚本:`.probe/mutation-wave0b.py`(6 条,全部实测变红)。
  ⚠️ **它不用 `git checkout --` 复原** —— 新增文件还没入库时会报 `pathspec … did not match`,
  于是**变异留在盘上**、脚本自己崩。改成按内存里的原文写回 + 断言「复原后与原文逐字相同」。
  设计全文与剩余波次:`docs/DESIGN-FRONTEND-IA.md`。

## 实体脊:一份判据 + 一圈邻居(2026-10-26 · 前端 IA 重构 Wave 1)

**症状**:同一个工件在五个地方被说到,而改版前那五处**各写一遍**「类型 / 状态 / 作者 / 时间」
⇒ 同一个工件有五种说法,读者没法把两处的话对上。

**两份新文件,职责严格分开**(混在一起就会退化成「第二个事实来源」):

| 文件 | 职责 | 不许长成什么 |
|---|---|---|
| `web/src/lib/entityMeta.ts` | **判据**:一份输入 ⇒ 一组事实(`MetaItem` = 标签 / 值 / 邻居地址) | 一个 React 组件(它**不 import React**,纯数据 ⇒ 测试可直接断言) |
| `web/src/components/ui/MetadataStrip.tsx` | **排版**:把事实渲染成一条带子 | 第二个事实来源(它不许自己决定「作者是谁」) |

构造器:`artifactMeta(a, opts?)` · `workMeta(w)` · `blockerMeta(b, titles?)`;
地址构造器:`memberLocation` / `workLocation` / `artifactLocation`(页面**不许手拼**地址)。

**四条判据**

1. **标签是契约** —— 同一类实体在任何地方用**同一个词**(「作者」不写成「产出者」)。
   `tests/web/entity-meta.test.ts` 把三个标签数组**逐字快照**下来。
2. **邻居必须有地址** —— 「作者」「产出于」「父项」「卡住」指向**真的地址**。
   ⚠️ **地址由 `lib/route.ts` 的 `toHash` 序列化,断言的是 href 逐字相等** ——
   拼错了会指向别的东西,而**拼错与拼对在屏幕上长得一样**。
3. **拿不到就明说,不留空** —— 标题读不到退成 `id`;不由任何环节产出 ⇒「不由工作项产出」;
   顶层环节 ⇒「顶层环节」;阻塞没登记卡住谁 ⇒「没有登记卡住的工作项」(**不是 "0"**)。
4. **链接是真 `<a href>`** —— 用 `onClick` 改 hash 的话,「右键复制地址 / 中键开新标签 /
   浏览器后退」三件全消失,**而页面看起来一模一样**(M6 变红)。

**防腐坏的哨兵**(`tests/web/entity-spine-wiring.test.ts`,源码级):
① `authorName ||` / `assigneeName ||` / `raisedByName` **只允许出现在 `lib/entityMeta.ts`**
—— ⚠️ 挑「带兜底的写法」而不是字段名本身:字段名在**原始字段区块**与 SVG `title=` 提示里
**本来就该出现**,那两处是「原始坐标」不是「身份的说法」;禁掉它们会逼着人把原始字段藏起来,那比重复更糟;
② 三个页面(`Works` / `ProjectDetail` / `Members`)都用了 `<MetadataStrip`;
③ **每一处 `<MetadataStrip items={…}` 都必须来自 `entityMeta` 的构造器**(不许手写 `items`);
④ 页面里不许出现 `"#/members?member="` / `"#/works?work="` 这种手拼地址。

⚠️ **`Works` 的图节点悬浮提示也改用同一份格式化**(`authorLabelOf()`)——
一处 tooltip 自己写 `authorName || authorAgentId` 就是**多了一个事实来源**。

回归:`tests/web/entity-meta.test.ts`(14)· `tests/web/metadata-strip.test.ts`(6)·
`tests/web/entity-spine-wiring.test.ts`(5)· 变异 `.probe/mutation-entity-spine.py`(8 条,全部实测变红)。
**基线 2311 passed / 121 files**。设计全文:`docs/DESIGN-FRONTEND-IA.md` §3.3 / §8.7。

## 「一圈邻居」:关系也收成一份判据(2026-10-26 · Wave 1 第三步)

**症状**:「**它连着什么**」这件事**三处各写各的,而且没有一处能点** ——
工件卡片印 `关联 parent→art_x`(原始 id + 英文关系词)、工件详情一节「关联(N)」
(标题能读懂但**不是链接**)、工作项面板的「前置」是**纯文本**、成员面板**根本没有这一面**。

**两份新文件,职责与实体脊严格同构**:`web/src/lib/relations.ts`(判据,纯数据不 import React)·
`web/src/components/relations/RelationsRail.tsx`(排版)。

| | 身份条(`lib/entityMeta.ts`) | 关系栏(`lib/relations.ts`) |
|---|---|---|
| 答 | 这是什么 | 它连着什么 |
| 拥有 | 作者 / 产出于 / 负责人 / 父项 | 相关工件 / 子项 / 前置 / 阻塞 / 负责的环节 |

⚠️ **两者的关系类互斥** —— 同一个事实两处说 = 读者没法把两处的话对上。

**四条判据**

1. **组有三态**:`ready`(算出来了,**可能 0 条** = 「没有」这个事实)· `loading`(还在拉)·
   `unavailable`(拉失败 / **没接这份数据**)。⚠️ **后两者都不是「没有」** ——
   与 `DataState` 四态、`ProjectLiveView.runtime = "unavailable"` 同一条纪律。
   ⇒ 上下文里**没接**的那份数据(这一页没取阻塞列表)⇒ `unavailable`,不是「空」。
2. **地址是地址本身** —— 真 `<a href>`;**阻塞的地址必须带项目 id**
   (`blockerLocation(b.id, projectId)`)—— 阻塞只存在于**某一个**项目里,
   而「当前项目」是**全局选择** ⇒ 不带项目 id 的地址是**半个地址**
   (只在「你正好在看那个项目」时成立,而链接的用处恰恰是从别处跳过来)。
3. **拿不到就退成 id,不留空**;**不适用的组整组不出现**(那是事实,不是故障)。
4. **接线必须有哨兵** —— 判据写得再好看,页面上没有 `<RelationsRail` 就是**零读者**
   (M11 / M12 两条变异把两页的关系栏删掉 ⇒ 变红)。

### 顺带修掉的两个真 bug + 一个「两个真相」

| | 原来 | 现在 |
|---|---|---|
| `?blocker=` / `?project=` | **没人读** ⇒ 「指向空气的地址」:点得动、跳得过去、落点没有那条东西 | `ProjectDetail.tsx` 真的认(定位 + 高亮 + 深链接切项目) |
| 深链接 | `WorksPage` 挂载时 `setPicked(undefined)` ⇒ **`#/works?work=w_1` 一打开就被抹掉** | 判据在 `lib/route.ts` 的 `shouldClearSelection`:**首帧不清**、项目没变也不清 |
| 「当前项目」 | 工作项页有一个**页面私有**的 `scope` ⇒ 同一应用里**两个**当前项目 | 只有 store 那一个 ⇒ **从这里发出的链接不会落在别的项目里** |

⚠️ **「没人读的参数」是「指向空气的地址」** —— 症状是「点得动、跳得过去、就是找不到」,
而链接本身**看起来完全正常**。⇒ **凡是产出地址参数的地方,都要有一处真的读它**(哨兵钉住)。

**回归**:`tests/web/relations.test.ts`(23)· `tests/web/relations-wiring.test.ts`(12)·
变异 `.probe/mutation-relations.py`(**12 条全部实测变红**)。**基线 2346 passed / 123 files**。

## 红壳与四态各收成一处(2026-11-04 · Wave 5)

**症状**:「这里出错了 / 这一项不对」在**十几个地方**各写一遍
`style={{ color: "var(--cinnabar)" }}` ⇒ 改一次颜色要改十几处,
而漏掉的那几处**看起来完全一样**(都是红字)⇒ **没有任何检查会红**。
四态(`loading/error/unavailable/ready`)也一样:Wave 0b 收进了 `ui/DataState.tsx`,
但只有四个读面文件真接上了,其余页面仍各写一遍手写三元链。

**两把原语,职责严格分开**:
- `web/src/components/ui/primitives.tsx` = **壳**:`RedNote` / `RedMeta` / `RedCard` / `RedEmpty` / `RedInline`;
  色值字面量 `var(--cinnabar)` 在这个文件里**只许出现一次**(连 `toneColor("cinnabar")` 也走它)。
- `web/src/components/ui/DataState.tsx` = **判据**:`DataState` / `remoteOf` / `remoteListOf`。
  ⇒ **壳是红的**是表现,**这一格是读不到还是空**是判据,不许混。

**三条容易踩的选择**

1. **条件色不算红壳** —— 「红 / 灰」二选一(`bad ? cinnabar : bone-dim`)是**状态色**,
   不是「这里写死了一处红」⇒ 扫描器对它**显式豁免**。
2. **`className` 是追加不是替换**;`style` 里的 `color` 会被壳色盖住(除非显式传 `color`)
   ⇒ 「壳是红的」不会因为顺手加个样式而失效。
3. **仪器比判据宽 ⇒ 会让人改代码;仪器比判据窄 ⇒ 会漏** —— 第一版 ratchet 按**精确 className 字符串**扫
   只抓到 **4 处**;放宽成「class 含这个壳 + 同一元素上有朱色」抓到 **13 处**(多出来的 9 处全是变体)。

⚠️ **第一版的正样本自检是坏的**:它断言「五种壳与朱色成对出现在 `primitives.tsx` 里」,
而壳被抽成原语之后**不再以字面量出现** ⇒ 那条自检会**当场失效**。
⇒ 现在正样本自检改成**合成样本**(已知红壳必须命中 / 变体壳必须命中 / 条件色必须不命中 / 无朱色不命中)
⇒ **判据自己也得有「已知答案」的样本**。

⚠️ **仪器也要有变异**(`.probe/mutation-wave5.py` 7 条实测变红):M3「让扫描器认不出已知样本」
与 M4「去掉条件色豁免」都是**把仪器改坏** ⇒ 它们让判据**绿**,只有靠「正样本自检」才抓得住。
⚠️ M5 第一版改的是**清单**(少列一个原语)⇒ 那是「把检查改弱」,测试**不会红**
⇒ 改成改**实现**(换掉那个原语的唯一用法)才抓得住。

**回归**:`tests/web/data-state.test.ts`(24 条)· 工具 `.probe/red-shell-scan.mjs`。
**基线 2417 passed / 126 files**。

## 「停止对话」的能力(2026-11-10)

**用户原话**:「和业务经理聊天的时候 没有停止对话的能力」。

**症状不是「没做」,是「做了但有一格是空的」**:中断链路**一直都在**
(`ClientCommand.interrupt` → `hub.onInterrupt` → `AgentSession.abort()`,
`src/platform/host/serve.ts` 的 `inflight` 登记表;端到端回归 `tests/platform/interrupt.test.ts`),
界面上也**一直**有一个「■ 中断」按钮 —— 但它的可见性只数**本地在飞的轮**:

- `selectProject` / `selectSession` / 刷新页面都会清 `inFlight`(WS 没有回放);
- 于是「刷新时正好有一轮在跑」⇒ **按钮不见了**;
- `ChatComposer` 的 Esc 武装条件是 `disabled && reason === "streaming"`,
  而那一刻输入框**没被禁用**(本地没有在飞的轮)⇒ **Esc 也不武装**;
- 而顶部那盏灯**照样显示「推演中」**(它读的是服务端那份运行态 `remoteRunning`)。

⇒ 屏幕上写着「推演中」,手上却没有任何办法停下来。更糟的是:此时再发一条,
服务端的忙闩会拒,原文是「与你对话的那位正在跑一个回合,等它结束或**先中断**」
—— **服务端叫你先中断,而界面上没有中断的入口**。

**修法(判据收成一处)**:新增 `web/src/lib/data.ts` 的 `interruptAvailableOf(activity, remote)`
—— **唯一**的「此刻能不能停」:
① 本地在飞的轮 ⇒ 能停;② 否则看服务端那份(`GET /live` / `GET /api/intake/live`)⇒ 它说有 ⇒ 能停;
③ `remote === null`(**读不到**)⇒ **不给入口**(摆一个按下去必然无效的按钮比没有按钮更坏)。

**四条配套**

- `ChatComposer` 新增 `interruptible` prop:输入区里多一个**「■ 停止」**按钮(就在「发送」旁边),
  **Esc 的武装条件改成它**(不再是「输入框被禁用」)。⚠️ 「能不能停」与「输入框该不该禁用」
  是**两个判据**:输入框的禁用只认**甲方通道在跑**(bug A 的纪律),而停止入口认**任何**在跑的回合。
  ⚠️ **2026-11-25 起(补话)对方回答期间输入框不再禁用** —— 那句话会补进当前这一轮(见「让回合可以跑得久 · 补话」)。
  禁用条件只剩「当前供应商没有 key / 没有上下文(不在接待会话、也没选项目)」;bug A 的纪律(内部角色在跑不许锁输入框)原样保留。
- `stores/chat.ts` 的 `refreshRunning` 现在看 `live.runtime === "host"`:
  运行态没接上(`unavailable`)⇒ `remoteRunning = null`(**读不到**),
  **不是**「一个人都没在跑」—— 此前正是这么读的(把「读不到」说成了「空闲」)。
- 服务端拒收(`code: "busy"`)现在被当成**「他正忙着」这条事实**而不是故障:
  顶灯走「推演中」,并把它记成运行态证据(于是界面上真的有那个中断入口);
  那句话在回合收口时过期(`agent_end` 清它),对话页照旧显示它
  (**用户的输入框已经被清空了** —— 静默它等于让用户以为消息到了)。
- 左栏那一句「加载失败:」**只对真的是取数失败的错误说**(别把「他正忙着」说成「加载失败」)。

**回归**:`tests/web/interrupt-stop.test.ts`(22 条)· `tests/platform/interrupt-live.test.ts`(2 条:
真 WS + 真 HTTP `/live` ⇒ **服务端那份快照真的报得出在跑的那一轮**(带 `trigger:{kind:"user"}`),
中断之后它真的从快照里消失 —— 否则界面会一直亮着一个按了没用的按钮)。
**变异自检** `.probe/mutation-interrupt-stop.py`(**12 条全部实测变红**)。
**基线 2441 passed / 128 files**。

⚠️ **第一版那条断言是弱的**(变异 M3 抓不住):它只断言页面上**有「■ 停止」这几个字**,
而状态行里也写着「■ 停止」⇒ 把按钮删掉而留下那行提示,断言照样绿。
⇒ 现在断言的是「那是个 `<button>`」(`/<button[^>]*>■ 停止<\/button>/`)。
⚠️ **「红的原因」要分两种**:vitest 的 `Failed Suites` = 模块没加载起来(语法/编译错,**不算数**);
`Failed Tests` = 测试跑到了、断言失败(或测试自己 `throw` 了一个错)**算数**。

## 「停止对话」的第二格:按了没反应的那一半(2026-11-10 · 第二轮)

第一轮修的是「**入口不见了**」;这一轮修的是「**入口在,按下去没反应**」。

### ① 服务端:中断登记必须在**第一次 await 之前**

`runAgentTurn`(`src/platform/host/serve.ts`)原先是 `await getOrCreateSession(...)`
**之后**才 `inflight.set(...)` ⇒ **建会话**那段 await 里按下的「停止」**落到空气上**:
服务端日志写着「没有正在跑的回合」(`onInterrupt` 的幂等分支),而屏幕上那盏灯还亮着
—— 用户看到的就是「按了没反应」。

⇒ 现在登记的是**中断意图**,不是一次 `abort()` 调用:

- `inflight.set(inflightKey, abortThisTurn)` 在**函数入口**(第一次 await 之前);
- `aborted = true` **先记意图**;`sessionRef` 还是 `null` 时**不调用** `abort()`
  (那时还没有会话可 abort);
- 会话一建好就兑现:`if (aborted) { … }` ⇒ **这一轮根本不要跑** ——
  不发模型请求、不花 token、不留副作用;⚠️ **也不发 `message_start`**
  (屏幕上本来就没有这一轮的气泡,发一个只会多一个空气泡),
  但**照发 `agent_end`**(前端要靠它把「推演中」收回去);
- ⚠️ **兑现方式是「别做了」,不是「做了再扔掉」** —— 中断不是丢弃。

### ② 前端:服务端那份运行态是**快照**,会过期

`remoteRunning` 是 `GET /live` / `GET /api/intake/live` 那一刻的样子,而 **WS 没有回放**:
回合结束时那条 `agent_end` 若因断线没送来,这份快照就**永远**说「在跑」⇒
那盏灯与「■ 中断」按钮一直亮着,而按下去服务端只会幂等忽略。

⇒ 三处补问:

- `lib/data.ts` 的 `remoteClaimsRunning(remote)`(**唯一**的开关判据)+
  `REMOTE_WATCH_INTERVAL_MS`(5 秒);
- `ChatSurface.tsx` 在它说「在跑」时**定期补问**(`setInterval` ⇒ `refreshRunning()`);
  `null`(**读不到**)⇒ **不轮询**(读不到的时候轮询只会得到更多的读不到);
- `stores/chat.ts` 的 `sendInterrupt()` **按完立刻补问一次** —— 用户可能是刷新过页面
  才按的,那一轮早就结束了。

⚠️ **补问不是新真相**:重问的还是服务端同一个读面。
⚠️ 这一格治的是**服务端那份**过期;**本地 `inFlight` 过期**(WS 在回合中途断线)不在此列
—— 本地那份由 WS 事件收口,断了就是断了(如实记着)。

### 回归

- `tests/platform/interrupt-before-session.test.ts`(**2 条**):用 `ServeOptions.createSession`
  这个 DI seam 把**建会话**做成慢的 ⇒「停止」必然落在那段时间里;
  断言这一轮**不跑**(`promptCalls === 0`)+ `agent_end` 照发;
  ⚠️ 另有一条**负样本**:没按停止时那一轮**照跑**(别把「建会话慢」当成「不跑」)。
- `tests/web/interrupt-stop.test.ts`(22 → **29 条**):`remoteClaimsRunning` 的四格 +
  「按完立刻补问」的**行为**断言(真的调了一次 `getProjectLive`)+ 页面补问的接线哨兵。
- **变异自检** `.probe/mutation-interrupt-stop.py`:**17 条全部实测变红**
  (新增 M13–M17:登记挪回 await 之后 / 意图不被记下来 / 按完不补问 / 页面不补问 / 开关恒为否)。

**基线 2450 passed / 129 files**。

## 「停止对话」的第三格:连接断了(2026-11-10 · 第三轮)

前两轮修的是「**入口不见了**」与「**按下去没反应**」;这一轮修的是「**连接断了**」。

### 现场

WS 断了之后:`PlatformSocket.ws.onclose` 只做**指数退避重连**(`web/src/lib/ws.ts`),
**不通知任何界面** —— 此前整个界面上**没有一处看得见「连接断了」**。于是三件事同时坏掉:

| 现象 | 根因 |
|---|---|
| **输入框永久禁用** | 输入框的禁用读**本地那张轮表**(`inFlight`),而断线期间结束的那一轮它的 `agent_end` **永远等不到**(WS 没有回放)⇒ 本地永远说「他在跑」。(2026-11-25 起对方回答时输入框**不再禁用**,这一格的成因已不存在;下面两条与重连对账仍然在。) |
| **「■ 中断」按下去没反应** | 传输层不在 OPEN 时那条命令被**静默丢弃**(`PlatformSocket.send` 此前直接 `return`) |
| **发出去的消息静默丢失** | `send` 静默丢弃 + **乐观上屏**已经让那句话看起来发出去了 ⇒ **用户以为消息到了**,而服务端一条也没收到 |

### 三件事

**① 传输层必须**说**「发出去没有」**(`web/src/lib/ws.ts`)**

`PlatformSocket.send(cmd): boolean` / `sendToProject(...): boolean` / `interrupt(...): boolean`
—— 此前它们**静默丢弃**(不在 OPEN 时直接返回)⇒ 调用方以为发出去了。
⇒ 现在返回 `false`,由调用方**如实说「没发出去」**。

⚠️ **判据只有一处**:**socket 自己返回的那个 `false`**(它看的是 `ws.readyState`)。
界面那份 `socketStatus`(store 的镜像)只管**显示**(重连提示 / 中断入口的可见性)——
拿镜像当闸门就是**两个真相**,漂开的时候是**用户那句话被吞了**。

**② 界面必须看得见「连接断了」**(`lib/ws.ts` 的 `SocketStatus` 三态 + store 镜像)

- `SocketStatus` = `connecting | open | closed` —— ⚠️ **「还在连」与「已经断了」是两件事**:
  前者等一下就好,后者要等重连。说成同一句就是在骗用户(他会以为是平台坏了,于是反复重试);
- `store.socketStatus` 由 `attachSocket` 订阅 `socket.onStatus` 得到(**显示用的镜像**);
- 断线时:页面一条 `RedNote` 横幅 + 发送键写「连接断了」+ 状态行说
  「这期间发不出去的消息与停止指令都不会生效」;
- ⚠️ **输入框不许因此被锁死** —— 用户那句话还在他手里(要能接着打,重连好再发);
- ⚠️ 中断入口(`lib/data.ts` 的 `interruptAvailableOf`)在**连接不在 OPEN 时不给** ——
  摆一个按下去必然无效的按钮比没有按钮更坏。

**③ 重连之后对账**(把过期的那几轮收掉)

`store.resyncAfterReconnect()`:按**服务端那份**(`GET /live` / `/api/intake/live`)对账 ——
服务端说「这个 agent 现在没在跑」⇒ 本地那条就是**过期**的 ⇒ 收掉
(`lib/data.ts` 的 `staleTurnIds`)。粒度与服务端忙闩一致:**`(上下文, agent)`**。

⚠️ **`null`(读不到)⇒ 一条都不动** —— 读不到的时候「清掉」就是在瞎猜,
而猜错的后果是「正在跑的一轮凭空消失」。
⚠️ 只清**当前上下文**的轮(别的上下文的轮,服务端这份运行态答不了)。

### 回归

- `tests/web/offline-recovery.test.ts`(**27 条**):三态的**四格**(能停 / 断了不给 / 还在连不给)、
  `staleTurnIds` 的四格、**断线时发消息与中断都「如实说没发出去」**、
  `PlatformSocket.send` 在不在 OPEN 时**真的返回 `false`**、
  断线时界面看得见、接线哨兵(`ws.ts` 的 `send` 返回 boolean / 发送失败要**撤乐观上屏** /
  `attachSocket` 订阅状态并在「从不通到通」时对账);
- ⚠️ **夹具也要跟上契约**:`tests/web/context-pointer-hygiene.test.ts` 的假 socket
  此前 `sendToProject` 返回 `undefined` ⇒ 新契约下被读成「没发出去」⇒ 那几条断言红了。
  **改的是夹具的返回值,不是断言**;
- **变异自检** `.probe/mutation-interrupt-stop.py`:**23 条全部实测变红**
  (新增 M18–M23:传输层谎报成功 / 不撤乐观上屏 / 中断谎报成功 / 中断入口不看连接 /
  过期轮不被认出 / 重连不对账)。

**基线 2477 passed / 130 files**。

## 「停止对话」的第四格:范围收窄 —— 只停甲方通道(2026-11-11 · 批次 32)

**用户原话**:「我说的停止,是指我和业务经理沟通的时候,当前的对话能终止下来,
而不是终止整个项目在做的事情」;「如果我要终止整个项目在做的事情,我会和业务经理讲,
业务经理再去和项目经理沟通」。

前三轮修的都是「入口/有效性/断线」;这一轮改的是**语义**:中断此前是**有意的超集**
(`onInterrupt` 按上下文前缀停**所有角色**的回合)—— 顺手按一下「■ 停止」,项目经理
正在跑的拆解、工程师正在跑的服务也会一起被杀。裁决之后:**甲方通道的停止入口只停
甲方↔业务经理那一段对话**;停整个项目走组织路线(告诉业务经理)。

**判据只有一个来源:角色属性(`ROLE_SPECS.clientFacing`)**,两侧同源:

- **协议**:`ClientCommand.interrupt` 加可选 `channel?: "client"` —— **缺省 = 旧超集**
  (停全上下文;CLI/运维场景保留,协议向后兼容)。前端两个停止入口(页头「■ 中断」、
  输入区「■ 停止」)一律带 `client`;写点只有一处(`stores/chat.ts` 的 `sendInterrupt`)。
- **服务端**:`hub.ts` 的 `onInterrupt(projectId, channel?)` → `serve.ts` 按
  `channelForAgent(db, agentId) === channel` 过滤在飞轮(`channelForAgent` 读
  `ROLE_SPECS`;**不许写死一个角色名** —— 与 `EXECUTOR_ROLES` 同一条纪律)。
- **前端判据**:`lib/data.ts` 的 `interruptAvailableOf(activity, remote, socket, opts?)`
  加 `opts.scope: "client"`:收窄时只数 `activity.client` / `remote.client` ——
  **只有内部角色在跑 ⇒ 不给入口**(按了也停不掉它们的按钮比没有按钮更坏;
  与「读不到不给入口」同一格逻辑)。

**回归**:`tests/web/interrupt-stop.test.ts`(29 → **34**:scope 四格 + 源码哨兵
—— `ChatSurface` 必须把 `scope: "client"` 传进判据)· `tests/platform/interrupt.test.ts`
+2 条真 WS(**带 channel 只停业务经理、PM 的 abort 次数必须是 0**;缺省 = 超集兼容,
两者都停)· 变异脚本 23 → **26 条全部实测变红**(M24 服务端忽略 channel 退回超集 /
M25 页面不传 scope / M26 传输层把 channel 丢了 —— 指令到了服务端却退化成停全部,
**看起来一样,语义全错**的那类变异)。
**基线 2502 passed / 131 files**(与批次 31 同库验证:A 未提交、B 已提交的合并状态
全绿后才提交 A —— ⚠️ 教训:上一轮「A 已提交 `26a30d5`」的记录是**假的**,那个对象
不存在 —— A 的提交当时根本没落盘,改动一直在工作区里;**提交哈希要当场 `git log` 核实**,
不能从记忆里拿)。

## 项目 = 列表 + 详情(2026-12-05 · 领域模型重构批 1)

**用户原话**:「1. 业务经理需要有对话历史 2. 项目是有列表的,项目详情展开才会看到各个工件
交付物啥的 2.现在产品的领域模型需要完全重构一下,你自己先思考清楚」。

整个重构分六批(存储 → 运行时 → 业务经理页 → 工具 → 收尾),**每一批独立提交、做完都是能用的产品**;
这一节记**批 1**(纯前端)与**批 2**(存储 + 读面)。后面几批的状态以各自的章节与 `git log` 为准。

### 目标模型(六批做完之后的样子,批 1 只落地了它的界面那一角)

```
对话 ──(挂在哪个项目,可空)──▶ 项目
甲方 ↔ 业务经理的往来            一个组织的工作间
· 没挂项目的对话(谈新项目、随口聊)   目标 / 状态 / 成员
· 项目对话:每个项目恰一条,         工作项(树 + 依赖)
  组织主动向甲方交代的话都落这里      工件 → 交付物 → 飞书
· 交付对话:每份交付物一条,         质检裁决 + 甲方验收
  同时是「已交付」的凭据            记录 / 成本 / 文件
```

### 批 1 做了什么

- **导航 3 项**:业务经理 / 项目 / 记忆(`tests/web/about-page.test.ts` 钉「恒 3 项」)。
- **项目页 = 列表 → 点开看详情**:`#/projects` 是列表(`features/projects/ProjectListPage.tsx`);
  `#/projects?project=X&section=overview|works|artifacts|deliverables|members|records` 是某个项目
  详情里的一个分段(`features/projects/ProjectDetailPage.tsx` + 六个分段内容)。左栏在项目页
  **就是那份列表**(`HistoryRail`,与主区列表共用分组判据 `entities/projectGroups.ts`)。
- **旧地址重定向**:`app/router.ts` 的 `LEGACY_ROUTES` 把 `#/project` `#/works` `#/artifacts`
  `#/deliverables` `#/members` 落到对应分段,带着项目与选中态;认不得的照旧回对话页。
  **落地即归一**(`useAppLocation.sync` 用 `replaceState` 把地址栏改写成规范形状)。
- **换项目不带选中态**(`switchProjectIn`):留住分段与 `view=`,`work=` / `artifact=` / `member=` /
  `blocker=` 一律不带 —— 原先每个页面各有一份「项目变了就清选中项」的效果(`shouldClearSelection`),
  现在项目与选中态都在地址里,那个效果连同判据一起删了。
- **界面里没有「当前项目」**:项目页不读 store 的 `projectId`;坐标机制(`app/deepLink.ts`)在项目页
  **停用**(`loc.route === "projects" ? null : …`)—— 那里的 `?project=` 是页面自己的状态,不是坐标,
  当坐标处理会在「别处换了说话对象」时把它从地址里清掉。对话页的范围此刻还住在 store 里,等批 4。
- **地址一律自带项目,取自实体自己**:`entityMeta` 的 `memberLocation` / `workLocation` /
  `artifactLocation` / `blockerLocation` / `projectLocation` 参数顺序统一是「先项目,后实体」;
  `relations.ts` 的 `projectOf` 读主体实体自己的 `projectId`(成员没有 ⇒ **不编地址**,`to: null`)。
  `dashboard.ts` 的每一档 / 每张卡都带项目(`toProjectSection`)。**页面不许手拼带 `?` 的项目内地址**
  (`tests/web/deep-link.test.ts` 扫全仓)。
- **原项目页拆成「概览」「记录」两个分段**:`ProjectOverview.tsx`(仪表盘 + 目标 + 待你回答 + 成本汇总)
  与 `ProjectRecords.tsx`(平台记录 / 内部协作 / 变更 / 阻塞 / 成本详单 / 文件系统);成本那一段抽成
  `features/projects/Cost.tsx`。
- **项目详情只取一次**(`ProjectsPage` 里 `useProjectDetail` 的唯一实例),页头与当前分段共用 ——
  切分段不重拉;页头的名字 / 状态 / 徽标与分段里的事实同源。

### 三条新判据(每条都有哨兵 + 真跑的变异)

1. **三种屏不许混**(`features/projects/screen.ts`,纯函数 `projectScreenOf`):列表 / 找不到 / 详情。
   **「找不到」只听项目自己那一次读明说的 `not_found`**(`useProjectDetail().notFound` ←
   `lib/data.ts` 的 `notFoundOf`,只认 `ApiError.code`,不认文案)。第一版靠「列表到齐了而它不在里面」
   来判 —— 那条路分不开「列表还没回来」与「真的没有」:首帧列表是空的,深链一打开会先闪一下
   「找不到这个项目」;列表读失败时永远判不出来。**读不到 ≠ 没有**,在这里的落点就是这一条。
2. **列表的四态**(`ProjectList` + `DataState`/`remoteListOf`):加载中 / 读失败 / 真的没有 / 有数据;
   只有 code 以 `_load_failed` 结尾的错误才算「项目列表加载失败」(`listErrorOf`,与左栏同一条判据)。
   页面拆成「取数(`ProjectListPage`)+ 渲染(`ProjectList`)」是因为静态渲染读不到 store 的当前值
   (与成员页「板 / 面板走组合组件」同一条约定)。
3. **徽标与条件绑在一起**:列表行上的「待答 N」「待验收 N」只在 > 0 时出现;详情页「交付物」页签上的
   计数同样。数读服务端算好的 `counts`,前端不自己数。

### 回归与变异

- 回归:新 `tests/web/projects-page.test.ts`(17)+ 随迁的 16 份(`app-route` 26 / `about-page` /
  `deep-link` 25 / `entity-meta` 19 / `relations` 25 / `relations-wiring` / `project-dashboard` 24 /
  `deliverables-page` 24 / `data-state` / `annotation-budget` / `text-budget` 等)。
  `tests/web` 合计 **71 个文件 / 1098 条**(基线 70 / 1064)。
- **变异**:`.probe/mutation-projects-page.py` **40 条全部实测变红**(路由 8 / 外壳 3 / 坐标与地址 5 /
  判据 6 / 项目页 15 / 徽标 1 / 深链接与实体脊 2)。
- **旧脚本这一批实跑了 15 份**(数字 = 实测变红的条数 / 总条数;`tests/platform` 那几份跑的是全量
  平台测试,所以它们运行期间**不许同时改源码或加迁移文件**):
  - **这一批改了它们钉的路径与签名,随迁后全红**:`mutation-dashboard` 10/10(锚点搬到
    `ProjectOverview.tsx`、`blockerLocation` 先项目)· `mutation-entity-spine` 8/8(M1 / M2 / M8)·
    `mutation-relations` 10/10(M4 / M10 / M11)· `mutation-wave2d` 5/5(M5)· `mutation-bm-page`
    63/63(P4;见证人名 S1 / S2 指向改名后的那条测试)· `mutation-feishu-deliverables` 38/38
    (F5 / F25 / F31)。
  - **不是这一批弄坏、是早就跑不起来的**(「变异点找不到」只在有人去跑的时候才看得见):
    `mutation-wave1`(7/7 —— 路径 `lib/route.ts` → `app/router.ts`)· `mutation-wave2e`(6/6 ——
    `lib/deepLink.ts` → `app/deepLink.ts`)· `mutation-wave5` M1(`RedNote` 早已不在工作项页)·
    `mutation-relations` M8–M9(钉 `shouldClearSelection`,那条判据随「项目与选中态都在地址里」
    退场,由 `mutation-projects-page.py` 的 R4 / W1 接班)· `mutation-feishu-deliverables` 的
    F5(2026-12-01 lark-cli `--as` 改成「调用方显式指定了就不覆盖」之后)与 F25 / F31(042 交付物
    分「交给甲方 / 内部记录」之后)—— 都是 V2 与其后那几批改了实现、没人回来跑脚本。
  - **没动、照旧全红**:`mutation-wave2b` 4/4 · `mutation-inspector` 6/6 · `mutation-chat-no-persona`
    5/5 · `mutation-text-budget` · `mutation-duties` 118/118 · `mutation-interrupt-stop` 26/26。
  - **教训与「有声明没读者要定期复核」同一条:自检脚本也要有人跑 —— 改到哪片区域,就把那片的
    脚本跑一遍。** 另:跑之前先确认没有别的脚本在跑同一批文件 —— 两份脚本交错改写同一个文件时,
    「复原」会把另一份的改坏内容写回去。

### 文字预算

10,645 → **10,747(+102)**:新增的一屏是列表页与详情外壳(93 + 36 + 15 + 六个分段名 14 = 158,
每行是名字 / 徽标 / 目标摘要 / 计数,没有解释段);四个分段因去掉各自的页标题与范围下拉共 −79,
原项目页拆成概览 / 记录 +6。悬停(`hint=`)14 → 12。逐文件明细在 `tests/web/text-budget.test.ts`。

### 还没做的(如实记)

- 这一批**只动了界面**:对话仍挂在项目上(「业务经理需要有对话历史」在批 2–4),对话页的范围仍在
  store 里(`selectProject` / `useProjectCoordinate` 还活着,等批 4 一起退场)。
  (批 2 之后:存储层对话挂的项目已可空,运行时仍按项目 —— 见下一节。)
- ~~`routes/Works.tsx` 与 `routes/Members.tsx` 仍是分段内容的家(导出 `WorksSection` / `MembersSection`);
  搬进 `features/` 是纯机械活。~~ ✅ **2026-12-07 收尾批搬完**:`web/src/routes/` 整个目录已删,五个页面文件在
  `features/works/WorksSection.tsx`、`features/members/MembersSection.tsx`、`features/memory/MemoryPage.tsx`、
  `features/about/AboutPage.tsx`、`features/harness/HarnessManagePage.tsx`(内容一个字没变,只搬 + 改路径字符串)。
  ⚠️ **`web/src` 里不许再出现 `routes/` 这个目录** —— 新页面一律放 `features/<域>/`。
- 页面文件搬迁 ✅(见上)、`session → conversation` 改名 ❌(要用户先定名字)、
  `docs/DOMAIN-MODEL.md` / `DESIGN-FRONTEND-V2.md` 的整体改写 ✅(批 6)。
  (2026-12-06 批 6:两份文档已按现状重写 / 整理;改名与搬迁**没做** —— 见「领域模型重构批 6」一节。)

## 领域模型重构批 2:对话成为一等实体(2026-12-05 · migration 043 · 存储 + 读面,只加不改)

**对话在库里成为一等实体**:迁移 043 + `storage/repo/conversations.ts` + 四条读面。
⚠️ **运行时一个字没动**(回合仍按 `projectId | null` 跑、会话池键不变、`adoptIntakeMessages` 还在)
—— 所以这一批提交之后**产品行为与批 1 完全一样**,新读面此刻没有前端读者(批 4 的业务经理页读它们)。
先立读面是为了让「对话」这一层的判据在运行时换键(批 3)**之前**就有一组可变异的测试钉着。
判据在 `tests/platform/conversations.test.ts`(**27 条**),变异在 `.probe/mutation-conversations.py`。

### 存储变了什么(每条都能对着 `migrations/043_conversations.sql` 核出来)

- **`kind` 的闭集 `main | thread` → `open | project | delivery`**(`repo/sessions.ts` 的 `SESSION_KINDS`;
  schema 的 CHECK 同步换 —— SQLite 改不了 CHECK,只能重建表):
  - `open` = **没挂项目的对话**(谈新项目、随口聊);存量里甲方另开的线也归这一类,**原来挂的项目保留**(历史不改写);
  - `project` = **项目对话**:每个项目**恰一条**(部分唯一索引 `idx_session_project_conversation`);
    组织主动向甲方交代的话、排空器触发的回合都落这里 —— 以前叫「主对话」,**界面上的词没换**;
  - `delivery` = **交付对话**:每份交付物一条,同时是「已交付」的凭据(以前叫「交付线」,一个字没改)。
  `insertSession` 的 `kind` 缺省**按「挂在哪」推**(没挂 ⇒ `open`,挂了 ⇒ `project`)—— 老调用方一个没改;
  交付对话必须**显式**说(它同时要带交付物 id,缺省推不出来)。
- **两列新加**:`last_read_at`(对话列表上的未读点)/ `archived_at`(**对话只归档不删除** —— 没有 DELETE 端点,
  测试里 `DELETE /api/conversations/:id` 回 404 且对话还在)。「接待会话全局只许一条」的
  `idx_session_single_intake` **不再重建**(业务经理要有对话历史,就得开得出第二条)。
- **`queued_client_messages.project_id` 放宽为可空**(没挂项目的对话里,甲方忙时说的话也要有账)。
- **043 是 `project_sessions` 的第三次重建**(009 / 012 之后;`queued_client_messages` 是第二次,036 之后),
  已在 `tests/platform/migrations.test.ts` 的 `INTENTIONAL_REBUILDS` 逐表登记。
  ⚠️ **不能照抄 012 的配方**:036 之后级联链长了一节 —— `DROP TABLE project_sessions` → 隐式 DELETE →
  `session_messages` 清空 → `queued_client_messages.message_id ON DELETE CASCADE` ⇒ **排队账也清空**,
  而 `PRAGMA foreign_key_check` 一声不响(实测 2 → 0)。所以备份**三张**;中转表名带 `_b043`
  (012 用过 `_backup`,重名会撞「表名不得被两个迁移重复创建」那条守卫)。
- **存量行的映射先看交付物、再看 kind**:024 之前开出来的交付线是 `kind='main'` + `channel='client'`
  (024 文件头写着「存量行不重写」)—— 只看 kind 分不出它们与真正的项目对话。⚠️ **漏了这一条的后果
  不是响亮失败**:一律判 `project` 才撞唯一索引;交给「同项目更早的 main」那条兜住,则被**静默降级**
  成另开的线,迁移不报任何错、逐表相等也看不出来,只有逐 id 的映射看得见(变异 M1 实测的是这种 ——
  我第一版把它写成「当场撞唯一索引」,是变异脚本跑出来的更正)。其余:没挂项目 ⇒ `open`;`thread` ⇒ `open`;
  同一项目多条不带交付物的 `main` ⇒ 按 `(created_at, id)` 最早那条是项目对话、其余 `open`。
- `last_read_at` 回填成那条对话里最新一条消息的时刻:升级不该把全部旧对话点成未读 ——
  **这是如实写下的取舍,不是「甲方真的都看过了」**。

### 仓储与读面

- **`storage/repo/conversations.ts`**(新;与 `sessions.ts` 的分工写在文件头 —— 行形状与唯一的行写口
  `insertSession` 留在 `sessions.ts`,这里只放对话这一层才有的判据):`listConversations`(按「最新一条
  **可能上甲方屏**的消息」排;未读 = 比已读时刻新的、说话人不是甲方的行;**一条消息都没有的对话不进列表**;
  归档的缺省不列)· `createConversation`(不写消息)· `markConversationRead`(只往前走)·
  `setConversationArchived` · `projectConversationOf`(**不惰性建**)· `attachConversationToProject`
  (立项转换:只改 `kind`、`project_id` 两列,消息一条不搬;三个前置条件都响亮失败。
  **批 3 的宿主在 `project_open` 之后调它,取代 `adoptIntakeMessages` —— 这一批它还没有运行时调用方**)。
- **读面**(`transport/http.ts`;映射在 `transport/views.ts`):`GET /api/conversations`(`?archived=1`)·
  `GET /api/conversations/:id/messages`(**不存在 ⇒ 404,不回空列表** —— 空列表与「还没有消息」长得一样)·
  `PATCH /api/conversations/:id`(只认 `{ archived: boolean }`,否则 400;「对话不存在 ⇒ 404」是两道门)·
  `POST /api/conversations/:id/read`;`GET /api/projects` 每项带 `conversationId`(还没有那条对话的项目
  **不带这个字段**,不是 null)。列表上的标题兜底只拼一次(`toConversationSummaryView`):项目对话 = 项目名 /
  交付对话 = 交付物标题 / 没挂项目的对话 = 自己的 title,没有就是 `null`(不编)。
- **「哪些行可能上甲方屏」的预筛只有一处**:`repo/sessions.ts` 的 `clientSurfaceFilter` ——
  `/api/bm/messages`、对话列表的「最后一条 / 未读」、单条对话的消息三个读面共用(此前它长在
  `listBmStreamRows` 的 SQL 里);`BmStreamQuery.sessionId` 是新加的可选筛选项;`/api/bm/messages` 的
  参数解析抽成 `streamQueryOf`(与单条对话的消息端点共用)。
  ⚠️ 预筛是前端 `channelOf` 的**超集**:平台通知(没有说话人)也在预筛里,所以「最后一条」可能是一条前端
  最终不显示的行 —— 已知的近似,方向是多报。

### 判据(哨兵 + 真跑的变异)

- `tests/platform/conversations.test.ts` 三组:
  - **迁移**:库停在 042(只灌 043 之前的迁移)、写一份盖住每种存量形状的夹具,再用**真的迁移跑一遍** ——
    ① **每一张表**的行数前后相等(只豁免 `schema_version` 自己那一行);② 外键扫描是**动态的**:
    `PRAGMA foreign_key_list` 现算 `project_sessions` 的传递子表,逐张核对「迁移正文里备份了它」
    (静态的「我记得有几张子表」就是 025 注释里那份漏了三张的清单);③ 逐 id 的映射(含
    「024 之前的交付线」「两条 main,created_at 相同按 id 决胜,与写入顺序无关」);④ 除类别之外一列不改、
    消息还挂在原来那条对话上、排队账原样、已读时刻回填;⑤ 索引与约束。
    **文件内自检**:把迁移改回 012 的配方(拿掉排队表那三行,每一行先断言找得到)⇒ 排队账 2 → 0、
    逐表相等那条当场报出 `queued_client_messages`,而 `foreign_key_check` 与 `integrity_check` **都是干净的**。
  - **仓储**:缺省与闭集、列表数哪些行 / 怎么排 / 未读、已读只往前走、归档、项目对话不惰性建、立项转换的三个前置条件。
  - **HTTP**:四条端点 + `conversationId`;与 `/api/bm/messages` 同一条消息长得一样。
- **真实库的副本上实跑**(`sqlite3 .backup`;只打印计数,副本用完即删):
  当时的库(1 条接待会话 / 2 条消息 / v42)→ 1 条 `open`,逐表相等;11-28 的旧备份(10 条会话 / 47 条消息 /
  v38,形状更全)→ 7 `delivery` / 1 `project` / 2 `open`,每个项目恰一条项目对话;两份都是外键与完整性检查干净。
  ⚠️ 那份额度跑光的库在这之后被清过,「17 条存量会话」不是常量 —— 判据永远是那几条 `SELECT COUNT(*)`。
- **变异**:`.probe/mutation-conversations.py` **46 条全部符合预期**(迁移 14 / 仓储 11 / `sessions.ts` 6 /
  视图 6 / HTTP 7 / `hub.ts` 2)。其中 **H6 是一条「必须不红」**:PATCH 的「对话不存在 ⇒ 404」有两道门
  (入口的 `getSession` + 仓储返回 null),只拆第一道仍然全绿;H7 两道一起拆才红 —— 纵深防线要拆两刀才破,
  这件事本身也得有判据。
- **旧脚本这一批实跑了 4 份**(数字 = 实测变红的条数 / 总条数):
  - **这一批改了它们钉的实现,锚点随迁后全红**:`mutation-bm-read-faces` 23/23(M2 / M15–M17 / M23 ——
    预筛抽成 `clientSurfaceFilter`、参数解析抽成 `streamQueryOf` 之后原文挪了位置,变异的语义一字不变)·
    `mutation-bm-stream` 28/28(S6 的 `kind` 字面量)。
  - **不是这一批弄坏、是早就跑不起来的**:`mutation-agent-conversations` 10/10 里的 M6 / M10 ——
    V2 批次 2(2026-11)把那一行写成四态链 `convState.kind` 之后锚点就失效了,脚本停在 10-26,没人回来跑
    (这一批只碰了那个文件里的 `kind` 字面量;判据「读不到 ≠ 共 0 条」一个字没变)。
  - **没改锚点、照旧全红**:`mutation-bm-page` 63/63。
- **旧夹具随迁**:17 条红全是 `kind: "main" | "thread"` 字面量(`collab` 1 / `knowledge-tier` 7 /
  `project-messages-window` 1 / web 8),逐个换成新闭集;`collab` 那条「接待会话全局只能有一条」改写成
  「没挂项目的对话可以有很多条;项目对话每个项目恰一条」;四条测试标题按新词汇改名。
- **基线**:**3415 passed / 4 failed / 189 test files**(批 2 提交前实测;4 条红一条没变)。

### 批 2 还没做的(如实记)

- ~~**运行时没换键**~~ —— **批 3 还清**(2026-12-06):`serve.ts` 取内部会话只经 `ensureMainSession`
  (按 `kind='project'` 认),`ensureSession(db, projectId, …, "internal")` 那条按「谁最新」取线的路没有调用点了
  (函数本身留到批 4 删);批 3 的哨兵钉着它不许回来。批 2 当时记的现场:
  `ensureSession` 仍按 `(project_id, channel)` 取最新那条 —— 项目里若有旧形态的内部线程
  (043 把它们归成 `kind='open'`、通道不变)且比项目对话新,它返回的仍是那条线程(2026-10-07 那起事故就是它)。
- ~~`GET /api/conversations/:id/live` 挪到批 3~~ —— **已做**(与忙闩换键一起,见下一节)。
- **上线不可逆**:043 + 044 之后旧构建读不懂新类别 / 新列 —— 重启活实例之前先备份库(`~/.sansheng/` 里已有
  `sansheng.db.pre-*` 这个惯例);这件事要用户点头才做。

## 领域模型重构批 3:回合按对话跑(2026-12-06 · migration 044 · 运行时 + 协议)

**批 2 让「对话」在库里成了一等实体;这一批让运行时也按它说话。** 用户看得见的变化只有两处:
① 在没挂项目的对话里,业务经理正回着时甲方再说一句**不再被拒收**(先落库,能补话就补进这一轮,补不了排队,
那一轮结束后这条对话自己续跑);② 立项之后那段对话不再「把消息搬走再删掉原对话」—— **它就是新项目的项目对话**。
其余是换键:忙闩 / 会话池 / 在飞登记表 / 运行态读面共用的「上下文」从 `项目 | <intake>` 变成
**对话挂的项目,没挂项目就是这条对话自己**。⚠️ **批 3 提交时前端的指令形状一个字没改**(仍发旧的 `send { projectId, sessionId? }`,服务端在枢纽里翻译 ——
过渡形状);**批 4 起前端发新形状,过渡形状已删**(带着 `projectId` 来 ⇒ `bad_command`)。

### 六处改动(每条都能对着代码核出来)

1. **上下文的键**(`runtime/turnScope.ts`,只有类型与纯函数;`transport/hub.ts`、`transport/views.ts`、`host/serve.ts`
   都引它 —— 放在那三处任何一处都会造出一个反向依赖):`TurnScope = string | { conversationId }`。
   挂了项目 ⇒ 项目 id(**项目里所有对话共用一把按角色的闩** —— 2026-10 定的粒度 `(项目, 角色)` 原样保留:
   业务经理在交付对话上正跑着,甲方切到项目对话也不能再给他开一轮,那是同一条常驻会话);
   没挂项目 ⇒ 这条对话自己(**两条没挂项目的对话各跑各的,互不算忙,一条里的停止不碰另一条**)。
   四个读者:`PlatformHub.isBusy / setBusy / acquireTurn`、`serve.ts` 的 `pooledKey`(`上下文::对话::角色`)
   与 `disposeSessionsFor` / `disposeOneSession`、在飞登记表(`InflightTurn.scope`)、`GET /api/conversations/:id/live`。
   `<intake>` 字面量退场;`scopeKey(null)` 响亮失败并说人话(老调用点漏改时报的是「不再用 null」,
   不是 `Cannot read properties of null`)。
2. **发到哪条对话只有一处判据**(`transport/hub.ts` 的 `resolveSend`;`handleRaw` 的 `send` 只调它):
   ⚠️ **下面关于过渡形状的条目是批 3 当时的形态,批 4 已删**(现在带着 `projectId` 来 ⇒ `bad_command`);
   留着是为了读得懂那一批的提交。
   - 新形状 `send { conversationId, content }`:`null` = **新开一条**(行跟着第一句话建,`message_start.sessionId`
     把 id 带回来);给 id ⇒ 就是那条,不存在 ⇒ `not_found` 并带上 `conversationId`,**不退回别处**
     (落到一条甲方看不见的对话里,比报错坏得多);
   - 过渡形状 `send { projectId, content, sessionId? }`:项目 + 省略 `sessionId` ⇒ 那个项目的项目对话
     (`ensureMainSession`,惰性建);给了 `sessionId` ⇒ 必须挂在这个项目里;`projectId: null` ⇒
     最近一条没挂项目的对话(`latestOpenConversation`,没有就新建),带 `sessionId` ⇒ 必须没挂项目;
   - 两个形状**同时给 ⇒ `bad_command`**(不猜以哪个为准);`interrupt` 同一对形状:新形状按对话
     (挂了项目 = 停整个项目,与「忙」同一个键;没挂项目 = 只停这一条),旧形状 `projectId: null` =
     所有没挂项目的对话(旧入口把它们并成一条)。
   - 忙分支:接了 `onUserMessageQueued` 的宿主一律排队(**没挂项目的对话不再例外**);没接的旧测试桩维持 `code: "busy"`。
3. **立项不改写历史**(`serve.ts` 的 `handleUserMessage` → `attachOnProjectOpen` →
   `repo/conversations.ts` 的 `attachConversationToProject`):没挂项目的对话里 `project_open` ⇒ 回合结束后
   **只改这一行的两列**(`kind='project'`、`project_id`),消息一条不搬、对话 id 不变,`project_opened` 带
   `conversationId`(就是它自己);再丢掉这条对话的常驻会话(工具面变了,留着下一句还用旧的那套)。
   `attachConversationToProject` 同时把这条对话未处置的排队账的 `project_id` 改过去(同一个事务)——
   保证「账上的项目 = 对话此刻挂的项目」,排空器按项目才查得到它。
   在**已挂项目**的对话里又立了一个项目 ⇒ 平台当场给新项目建一条项目对话(`ensureMainSession`),
   `project_opened.conversationId` 是那一条(界面上「去它的对话」才有落点 —— 方案原文写「惰性建」,
   惰性是给排空器第一次叫醒兜底的,拿它当链接目标就得再造一个「点了才建」的入口,不值得),原对话不动。
   `adoptIntakeMessages` 与 `resolveClientTargetSession` 删除;`serve.ts` 里原先按 channel 取内部会话的
   `ensureSession(db, projectId, …, "internal")` 全部换成 `ensureMainSession`(按 `kind` 认 —— 批 2「还没做的」
   第一条在此还清);`ensureSession` 本身在批 4 删了。
   「没挂项目的对话里那次立项**不叫醒组织**」(用户还没看过目标)一个字没动,`dispatch-trigger.test.ts` 钉着。
4. **没挂项目的对话里忙时**(批 3 之前是直接拒收,理由是「排空器按项目查不到它」;拒收 = 那句话哪儿都没落):
   落库 + 记账(`queued_client_messages`,`project_id IS NULL`)→ 能补话就补进当前这一轮(`trySteer` 按
   `(上下文, 对话, 业务经理)` 找那一轮,不再取「主对话」)→ 补不了 ⇒ 那一轮结束后宿主**自己续跑这条对话**
   (`continueOpenConversation`:业务经理再跑一轮,任务正文就是那些话,trigger 是 `todo / answer_client_message`,
   与排空器那条 `answer_client_message` **同一份正文** —— 渲染抽到 `runtime/queuedTask.ts`,两处各写一遍漂的那天
   就是「项目里带得上、没挂项目的对话里答非所问」);10 秒兜底定时器多扫一条 SQL(`drainAll` 末尾的
   `openConversationsWithQueued`:没挂项目 · 没处置 · 预算没满 · 没归档)。**四道闸**:
   轮数上界(`maxCascadeRounds`,与排空器同一个数)/ provider 刹车期内不跑 / 每句话的尝试预算(下面第 5 条)/
   甲方按过停止的不自动续跑。甲方亲自开口的那一轮把没处置的排队话**全部**带上(`renderUserTurnWithQueued`,
   不看尝试次数)——「最坏情况也不丢话」。
   ⚠️ **续跑有两个入口,各管一条路,少一个都有一句话只能等 10 秒兜底**:排队那一刻敲的那一下
   (`handleUserMessageWhileBusy` 末尾 —— 它让续跑**先在闩上等着**,一轮一放就接;也是「续跑那一轮里
   又排下话 ⇒ 收尾后紧接着再跑一轮」的门铃)与**回合收尾处**那一下(只管一种残留:补话的回执没来、
   这一轮就结束了 —— 那时排队那一刻的入口根本没走到)。
5. **迁移 044**:`queued_client_messages.attempts INTEGER NOT NULL DEFAULT 0`(纯加列,没有 DROP、没有表重建)。
   排空器那份预算(`dispatch_attempts`)的 `project_id` 有外键、必须挂项目,没挂项目的对话用不了。
   **它是限流,不是判据**(与 `dispatch_attempts` 同一条定性):记在库里,重启后还算数;烧穿 ⇒ 不再自动续跑,
   并**如实告诉甲方一次**(WS `error { code: "queued_exhausted", conversationId }` + 日志;不落 `system` 消息 ——
   没挂项目的对话里没有「组织运行态」那一页,落进去前端只会数成「另有 N 条平台通知」而无处可看)。
   不烧它的两种情形,判据都在宿主:刹车期内根本不跑;甲方按了停止 ⇒ 这条对话里没处置的**记满**
   (`exhaustQueuedClientMessages`,留给他的下一句)。
   ⚠️ **预算有两道筛,任拆一层测试都可能是绿的**:定时器那一趟挑哪些对话(`openConversationsWithQueued` 的 SQL)
   与续跑自己带哪些话(`continueOpenConversation` 里的过滤)。后一道只在**不经定时器**的触发路上起作用
   (甲方亲自开口的那一轮也失败了 ⇒ 回合收尾处续跑)—— 钉它的是那两条用例,不是「定时器不再选中」那条。
   ⚠️ 续跑失败一轮记一次尝试,**包括 provider 故障** —— 这与排空器**聊天路径**同一条处置
   (`answer_client_message` 等待办今天也是 `failed` 就 `bumpAttempt`);工作路径那种「provider 故障不烧预算」
   (`brakePaused ⇒ resetAttempt`)这里没有照搬,是已知的不对称,如实记。
6. **读面**:`GET /api/conversations/:id/live`(「此刻有没有人在这个上下文里跑」—— 与「忙」同一个键,
   界面说「能发」与这里说「没人跑」必须同源;对话不存在 ⇒ 404;宿主没接上 ⇒ `runtime: "unavailable"`)。
   `IntakeLiveView` 改名 `ConversationLiveView`、旧名字的过渡别名批 4 已删(`lib/api.ts` 的 `getIntakeLive` 随 `/api/intake/*` 退场);`toIntakeLiveView` 同理(报的是全部没挂项目的对话)。
   `message_queued` / `message_steered` / `error` 的 `projectId` 放宽为可空,`error` 与 `project_opened` 多带 `conversationId`。
   在归档的对话里开口 ⇒ 取消归档(对话只归档不删,说话就是「还要用它」)。

### 判据(哨兵 + 真跑的变异)

- 新哨兵 `tests/platform/conversation-runtime.test.ts`(**44 条**,类型干净),四组:
  - **纯函数**:`scopeOf` / `scopeKey` / `turnInScope` 的两支与负样本;`null` 响亮失败。
  - **枢纽(不起宿主,假的 WS 连接)**:`null` 每次是新对话、不存在的 id 不退回别处、两个形状同时给不猜、
    过渡形状的四种落点与两种 `not_found`、两条没挂项目的对话互不算忙、挂同一项目的两条线共用一把闩、
    未接排队的宿主维持 `busy`、`interrupt` 的新旧形状。
    ⚠️ 批 4 起「过渡形状 / 新旧形状」那几条用例换成了「带着 `projectId` 来 ⇒ `bad_command`」(`send` / `interrupt` 各一条)。
  - **端到端(真宿主 + 真 WS + 注入的假 SDK 会话)**:按 `conversationId` 发话 / 归档取消 / 立项转换(同一个 id、
    消息一条没搬、旧会话被丢、之后的新会话带项目上下文)/ 已挂项目的对话里立项 / 补话 / **补话没赶上一轮结束** /
    排队 + 续跑 / **续跑那一轮里又排话** / 10 秒兜底那一趟 / 预算 / **预算烧穿后甲方那一轮也失败** /
    停止 / **停过之后甲方那一轮也失败** / 刹车 / 两条对话互不连坐 / 按对话的运行态读面。
  - **存储与源码哨兵**:挂上项目时排队账跟着走、迁移 044(停在 043 的库加列后旧行一行不动、全新库的列定义、
    文件里只有一条加列语句)、预算仓储的四个读写面、`toConversationLiveView` 的两半、
    `<intake>` / `adoptIntakeMessages` / `resolveClientTargetSession` / `ensureSession(` 不许回来(只看代码行)。
- **老测试迁移**(判据一条没丢):`busy-latch-granularity` ⑤ 从「接待会话上恰好一条被拒」改成
  「第二条排队、不建第二条会话、回合结束后这条对话自己带上」;`session-threads` ②③ 按新键与新契约改写
  (会话池键第一段必须经 `scopeKey`、`<intake>` 不许回来、`send` 的新旧两个形状);`main-session-routing` 的
  「`ensureMainSession(null)`」改成响亮失败 + `latestOpenConversation`;`interrupt` 两份的 `isBusy(null)` 改成
  按 `runningTurns()` 判;`conversations` ① 那组迁移用例限定「只跑到 043」(044 另有自己的用例)。
- **变异**:新脚本 `.probe/mutation-conversation-runtime.py`(**42 条,42/42 实测变红**,2026-12-06)。
  ⚠️ **首轮是 35/41,漏网的 6 条值得记** —— 没有一条是「测试全写错了」,分三类:
  ① **判据弱(2 条)**:回合收尾处那次续跑(S5)—— 普通排队在排队那一刻已经有一次续跑在等闩,所以那条调用点
  管的「补话回执没来」那条路**没有任何用例走到**;续跑自己那道预算筛(S8)—— 没有绕开定时器筛选的用例。
  各补了一条端到端用例才咬合(上面加粗的那三条就是补的,外加 S16 那条)。
  ② **脚本点名写错(3 条)**:S11 / Q1 期望「甲方按了停止 ⇒ 兜底也不带」那条用例变红 —— 它是**负断言**,
  两道筛任拆一层它都绿(见上面第 5 条的 ⚠️);S15(会话池键丢掉上下文段)今天**行为上观测不到**
  (唯一按前缀丢弃的调用点是按对话丢,而没挂项目的对话的上下文键恰好就是对话 id),只有源码哨兵钉着。
  ③ **改得不够坏(1 条)**:I1 的变异本身编译不过(重复声明)—— 「编译/套件级红」不算数,重写成能编译的形状。
  脚本因此改了两处:没咬合的条目**总是**打出「实际红了的测试」(点名写错与判据没走到那条路,长得不一样);
  全绿时说「全绿(变异没被抓住)」而不是「解析不到测试统计」(读的人会去查一个不存在的崩溃)。
  六份旧脚本(对话存储 / multica 借鉴 / 长回合 / 停止 / 关系图 / 项目页)顺带都加了「只跑指定编号」的参数
  (`python3 .probe/mutation-<名字>.py <编号>…` —— 只重跑改过的那几条,不用等整份)。
- **旧脚本(这一批改了它们钉的实现,锚点随迁后真跑;2026-12-06 串行跑完,日志 `/tmp/ss-b3/mut-old.log`)**:
  `mutation-conversations.py` **46/46** · `mutation-multica-borrow.py` **14/14** · `mutation-interrupt-stop.py`
  **26/26**(复原后绿)· `mutation-long-turns.py` **51/51** · `mutation-relations.py` **10/10** ·
  `mutation-projects-page.py` **40/40**。⚠️ **跑之前先用 AST 静态核对锚点**(不 import、不执行脚本 ——
  它们有的没有 `__main__` 守卫):七份脚本 0 漂移;跑完再核一次 = 源码逐字复原的证据
  (`git status` 只能看出「哪些文件动过」,看不出「动过的文件里有没有留着一条没复原的变异」)。
  脚本**串行**跑、跑的期间一个字都不改它们会动的文件(每一轮都要从干净的源码出发)。
- **基线**:**3461 passed / 4 failed / 190 test files**(批 3 提交前在**只含批 3 改动**的树上实测 ——
  下一批的草稿文件先挪出仓库再跑:文字预算 / 分层 / 对话面不出现角色名那几条哨兵会扫到新文件):
  两端 tsc 0 错、`check:design` E1–E14、build 通过;4 条红一条没变。比批 2 多的 46 条里 44 条是
  `tests/platform/conversation-runtime.test.ts`。

### ⚠️ 几处容易读错的地方

- **「忙」的粒度没变细**,只是键的第一段从「项目」变成「上下文」:挂同一个项目的两条对话仍然共用一把闩
  (一条常驻会话不能被两条流同时写);没挂项目的对话之间才互不相干。
- **续跑不是排空器**:它不查待办、不写 `dispatch_attempts`、不看项目状态,只读一条对话的排队账。
  项目里的对话排队照旧归 `answer_client_message`(回合按待办跑)—— 两条路读同一张账、同一份任务正文。
- **`attempts` 记在每一句排队的话上**,不在对话上:一句话烧穿不影响之后新排的话(那是另一批,再说一次)。
- **旧形状已删**(批 4):前端与 `tests/platform/*` 全部迁到 `conversationId`;现在带着 `projectId` 来 ⇒ `bad_command`
  (判据在 `resolveSend` / `resolveInterrupt`,用例在 `tests/platform/conversation-runtime.test.ts`)。

### 还没做的(如实记)

- **没有与真 SDK / 真模型实测**:立项转换(真会话 `dispose` 之后新会话带项目上下文)、没挂项目的对话里的
  补话与续跑、`project_opened` 之后前端那条流的衔接,端到端用的都是真宿主 + 真适配层 + 假会话。
  真模型冒烟**开跑前先问用户**(烧的是他的额度)。
- **前端读 `conversationId` 是批 4 接上的**(`stores/events.ts` 的 `project_opened`):这条对话自己变成了项目对话 ⇒
  改坐标并给一句解释;在别的对话里立的项 ⇒ 给一条去那里的链接、不把人拽走。批 3 提交时它还没有前端读者。
- **`queuedMaxAttempts` 没有命令行旋钮**(与排空器那份预算一致:`DEFAULT_MAX_ATTEMPTS` 也没有)。
- **会话池键里「上下文」那一段今天行为上观测不到**(见 S15):留着它是键的定义的一部分,不是冗余 ——
  以后若出现「按项目丢会话」的调用点,它才起作用;现在别去删它,也没有行为级的用例护着它。
- **上线不可逆**:043 + 044 之后旧构建读不懂新类别 / 新列 —— 重启活实例之前先备份库,且要用户点头。

## 领域模型重构批 4:业务经理页 = 对话历史 + 单条对话(2026-12-06 · 前端重接 + 过渡形状退役)

**批 3 让运行时按对话说话;这一批让界面也按对话说话,并把过渡形状删掉。** 用户原话:「业务经理需要有对话历史」。
界面上看得见的变化:① 业务经理页左栏是**对话历史**(按最后一条消息的时刻分组:今天 / 7 天内 / 更早;每行:标题、
多久以前、未读点、「等你 N」;归档的收进「已归档」、能取回);② 主区是**选中的那一条对话**,「发给谁」这个选择没有了
(发给谁由打开的是哪条对话决定);③ 「+ 新对话」发出第一句才建行(不留空对话);④ 界面里**没有「当前项目」**
(`app/deepLink.ts` 那套项目坐标随之退场 —— 判据 6)。上一轮(2026-12-04 起)那条「跨项目的流」退役,
只留 `GET /api/bm/actions` 与行动区。

### 做了什么(每条都能对着代码核出来)

1. **store 拆三域 + 一个跨域文件。** `web/src/stores/chat.ts`(2031 行)删除:
   - `stores/connection.ts`(连接:socket / 连接态 / 用量)· `stores/projects.ts`(项目列表 + 四个 revision)·
     `stores/conversations.ts`(对话域:此刻打开的那条对话、它的消息、**所有**对话的在飞轮、历史列表);
   - `stores/events.ts`(`applyEvent` / `resyncAfterReconnect`):一条 WS 事件会同时动三处,它不属于任何一个域 ⇒
     **只有它 import 三个域;三个域互不 import,也都不 import 它**(`tests/web/layering.test.ts` 钉住);
   - `entities/turn.ts`:「一轮」的形状。判据层(`lib/data.ts`、`entities/streamCards.ts`)为了一个类型去 import store
     就是双向依赖 ⇒ 形状搬到判据层,store 原样 re-export(消费面的 import 路径不变)。
   **「当前」只有一样:`conversationId`**(`null` + `draft` = 新对话草稿)。旧 store 的 `projectId` / `intakeActive` /
   `sessionId` 三个「说话对象」指针全部退场;`turns` 只是当前这条对话的消息(换一条 = 清掉重取),
   在飞表 `inFlight` 记着所有对话的轮(切过去要能接得上正在流的那一轮;渲染与状态只认当前这条的)。
2. **地址是唯一真相**(`app/conversationAddress.ts`,全应用只挂一次):`#/chat?conversation=<id | new>`;
   裸 `#/chat` = 最近的一条没归档的对话(等历史列表回来再落定 —— 列表没回来什么都不做:「还没查过」不是「没有对话」);
   store → 地址只有一种情形(**草稿落成**:服务端跟着第一句建了行、把 id 带回来),而且要**等地址真的到了**
   才清那一位(`draftAdoptedId`)—— 早一步清,下一帧看到「地址 new + store 开着 X」就把人带回草稿。
   ⚠️ **不能拿「store 开着一条对话」推断草稿落成**:「从对话 X 点『新对话』」那一瞬间长得一模一样,推断会把人弹回 X
   (写这一批时抓到的真 bug)。旧的 `#/chat?project=X` 只在对话页被读并重定向到项目 X 的项目对话;
   生成它的地方只剩两个(`app/router.ts` 的 `toProjectConversation` 兜底、`lib/entityMeta.ts` 的消息来源 ——
   语料块只知道自己挂在哪个项目),`tests/web/deep-link.test.ts` 钉住。知道是哪一条就直接给那一条:
   `toProjectConversation({ id, conversationId })`(项目列表每一行、项目详情页头、概览的卡片、行动区都带)。
   ⚠️ **「项目列表读到了」= 真的取到过一次**(`projectsLoadedOf`:项目域的 `projectsFetched`,空列表也算读到;
   读失败不算),不许拿「没在加载」顶替 —— 页面刚打开、还没开始取的那一帧「没在加载」恰好为真 ⇒ 空列表
   被当成「读到了、里面没有这个项目」⇒ 整页加载 `#/chat?project=X` 把人拽去了项目页(2026-12-06 无头浏览器
   走查抓到;单测喂的是现成的 `projectsLoaded`,所以一直是绿的)。回归 `tests/web/project-list-loaded.test.ts`
   (4 条,第一帧按**全新模块的初值**摆 —— 公共夹具的复位帮不上忙:复位会把这一位写回去)。
3. **事件怎么分**(`stores/events.ts`):消息类事件按**对话**(`sessionId` 就是对话 id)认「是不是当前这条」;
   项目级事件(提问 / 工作项 / 阻塞 / 停摆 / 工具开始动)按**当前这条对话挂的项目**认。
   收口(`agent_end`)只把当前这条对话的轮落进 `turns`,别的对话的轮收口即出表(它们在历史里,打开时由 REST 交出
   已落库的那一份)。`error` 带了 `conversationId` 就按它;只带 `projectId` 的按当前这条对话挂的项目对(见「还没做的」)。
   ⚠️ **两处「缺了就抛」,不降级**:`sessionOfEvent`(消息类事件缺 `sessionId`)与 `originOfMessageStart`
   (缺 `source` / `trigger`)。`undefined === undefined` 是真的 —— 一个漏填 `sessionId` 的夹具会让「按对话收口」
   的判据把所有漏填的轮都当成同一条对话的,测试全绿而什么都没钉住。配套的夹具闸:
   `tests/web/fixture-envelope-fields.test.ts` 第 4 条(消息类事件的夹具必须带 `sessionId`)。
4. **对话历史**(`features/chat/ConversationRail.tsx` 渲染 + `entities/conversations.ts` 纯函数):
   - 标题只有服务端一个来源(项目对话 = 项目名、交付对话 = 交付物标题、其余 = 第一句话的前 24 个字);前端不拼,
     读面没算出来时如实叫「对话」(不拿 id 顶上)。页头的兜底按可靠程度排(`conversationHeadingOf`):新对话草稿 ⇒
     「新对话」/ 读面还没回来 ⇒「正在打开…」/ 认识它但没有名字 ⇒「对话」/ **地址点名了一个此刻读不到的对话**
     (没有哪个读面认识它、消息读面读失败)⇒「对话读不到」。⚠️ 「还没有标题」(`meta === null`)不等于草稿期:
     走查抓到过 `#/chat?conversation=<库里没有的 id>` 页头写着「新对话」、消息区却是「对话读不到:对话不存在」
     (`meta?.title === undefined` 把它捎带了);薄壳那一行现在是
     `draft: draft || (meta?.title === undefined && !unreadable)`;
   - 「等你 N」读项目列表**已有的**计数(待答 + 待验收),按项目对上 —— 同一个状态不许有两种说法;
     项目列表里找不到那个项目 ⇒ `null`(**读不到 ≠ 0**;徽标只在大于 0 时才有);
   - 归档的单独一组、**默认收起**;在列的每一行都能归档,归档的能取回(对话只归档不删);
   - **读不到 ≠ 没有**,四态分开:没查过(什么都不说)/ 加载中 / 真的没有(指路「+ 新对话」)/ 读失败(带重试,
     手上那一份照常显示)。重新拉取时手上还有上一次那一份 ⇒ 不闪「加载中」。
   ⚠️ 组件拆成「取数 + 渲染」两半(`ConversationRail` / `ConversationListView`):zustand 在 SSR 下读的是
   **server snapshot**,测试渲染的是纯 props 的那一半(与项目页 `ProjectListPage` / `ProjectList` 同一条约定)。
5. **发送**:`send { conversationId, content }` / `interrupt { conversationId, channel: "client" }`。
   草稿的第一句(`conversationId: null`)不做乐观上屏(没有 id 可标),回显(`message_start` 的 `sessionId`)把新对话的 id
   带回来 ⇒ 草稿落成、用发送时记下的原文补出那一轮;这期间 `awaitingId` 锁住输入(再发一句 `null` 会被服务端当成
   **再新开一条**),回执超时 ⇒ 草稿重新可发并如实说一句。
6. **退役(服务端)**:`GET /api/bm/messages`、`GET /api/intake/messages` / `/usage` / `/live`、`GET /api/sessions`、
   `POST /api/projects/:id/sessions`、`transport/hub.ts` 的 `ensureSession`、过渡形状
   `send { projectId, sessionId? }` / `interrupt { projectId }`(现在带着 `projectId` 来 ⇒ `bad_command`,不猜)。
   **留用**:`GET /api/bm/actions`(行动区是全局的:每行带项目名,当前对话所属项目的那几行排在最前、不标项目名)、
   `GET /api/projects/:id/messages`(项目「记录」段读内部记录)、`GET /api/projects/:id/sessions`(只读清单)。
   **退役(前端)**:`stores/chat.ts`、`app/deepLink.ts`、`entities/bmStream.ts` 里拼流的部分(只剩行动区那几个纯函数)、
   `lib/api.ts` 的过渡别名(`getIntakeLive` / `IntakeLiveView`)。

### 判据(哨兵 + 真跑的变异)

- **新哨兵(web)**:`conversation-stream`(**33** 条:两层怎么合 / 取回 / 回执 / 收口 / 重连对账)· `conversation-store`
  (**32** 条:事件属于哪条对话 / 别的对话的事件不碰这一条 / 换一条 / 标已读 / 历史列表 / 归档 / 运行态 / 发送的闸)·
  `conversation-rail`(**21**)· `conversation-address`(**27**)· `conversation-draft`(**11**,前身 `intake-user-echo`)·
  `conversations-entity`(**23**)· `project-list-loaded`(**4**,项目列表「读到了过」)· `layering`(**11**;新加的一条:
  **已删模块不许残留 import** —— 只类型的导入在 vitest
  里被擦掉,`stores/chat` 删掉之后七份测试还在 import 它的类型而全绿)。公共夹具 `tests/web/_store.ts`(一次摆好三域的现场)、
  `tests/platform/_conversations.ts`。
- **新哨兵(平台)**:过渡形状一律 `bad_command`(`send` / `interrupt` 各一条)、没接排队的旧测试桩维持 `busy` 并带上
  `conversationId`、`GET /api/projects/:id/sessions` 只读不凭空建对话(`project-sessions-http`,7 条)、
  **批 4 删掉的旧读面与过渡形状不许回来**(源码哨兵,在 `conversation-runtime.test.ts` 的「④ 删掉的东西不许回来」里)。
  `conversation-runtime.test.ts` 批 3 提交时是 44 条,现在是 **43**:五条「过渡形状照常工作」的用例换成四条
  (两条 `bad_command` / 缺 `conversationId` 的拒绝 / 「删掉的东西不许回来」)。
- **老测试迁移(判据一条没丢)**:58 份改;改名两份(`session-index-http` → `project-sessions-http`、
  `bm-stream-surface` → `conversation-stream-surface`);删三份(`intake-live` / `bm-stream` / `intake-user-echo`,判据都迁走了);
  新加七份(下面「新哨兵」)与两个公共夹具。行为回归的脊柱(`steer` / `busy-queue` / `interrupt-stop` /
  `turn-watchdog-host` / `offline-recovery` / `turn-log-refresh` / `main-session-routing`)按新键改写。
  退役与改名的清单见下面「退役的测试」。
- **变异(新脚本三份,2026-12-06 整份实测)**:`.probe/mutation-conversation-stream.py`(**42/42**)·
  `mutation-conversation-store.py`(**28/28**)· `mutation-conversation-page.py`(**50 条:48 红 + 2 条等价变异退役**;
  其中 8 条钉的是走查抓到的两处:P12–P16「项目列表读到了过」、N13 / P17 / P18「读不到的对话不叫新对话」)。
  旧脚本九份锚点随迁后真跑,见下面「变异脚本台账」。

#### ⚠️ 写这一批时抓到的:变异脚本模板的缺陷(41 份里 39 份都有)

主循环里跑完一轮 vitest **不复原**,只在 `finally` 里整批复原 ⇒ 后面文件的变异是带着前面文件「最后一条变异」
一起跑的(每个文件自己从原文出发,但**别的文件**留着残留)。两种假象都实测到了:

- **假红**:点名的那条测试是被残留弄红的(例:实体文件留着「空组也渲染」,后面每一条的「分组那条红」都是它弄红的);
- **假不红**:残留把这条变异盖住(例:前一条拿掉了「起回执计时器」,后面「回显到了不清计时器」就永远观察不到 ——
  在沙箱副本里单独施加它,测试当场红)。

判别方法记下来:**没咬合时先看「实际红了的测试」**,分清「点名写错」与「判据没走到那条路」;再把变异单独施加在
干净的树上复现一次。本批的处理:这一批动过的 12 份(3 新 + 9 随迁)全部改成**循环内复原**并整份重跑
(`f.write_bytes(originals[rel])`,紧跟在 `run_vitest()` 之后);新脚本同时加了「只跑指定编号」
(`python3 .probe/mutation-<名字>.py C12 E3`)与 `RETIRED` 表(等价变异如实列出、汇总单列,不静默删)。
~~**其余 29 份没有补、没有重跑** —— 它们以前报的「N/N 变红」对多文件脚本里**后面文件**的条目,只能读作
「那次运行里点名的测试红了」,不是「每条变异都被自己的测试咬合」。如实记,排在后面。~~
✅ **2026-12-07 更正并补完**(见文末「收尾批 · 变异脚本台账」):「29 份」是减出来、没有量过的数 ——
量出来是 **7 份**只在 `finally` 里整批复原(已全部改成逐条复原);更要紧的是当时**15 份不按 Failed Tests 判红**
(没人提过,已全部改准);41 份在这一天全部串行真跑过一遍。

首轮 14 条没咬合,逐条的归宿(没有一条是「改测试去迎合」):**真的缺测试 4 条**(切到草稿之后在途的取回 /
`reset` 之后取数状态归零 / 标题为 `null` 的那一行 / 详情页头的「对话」)⇒ 补测试;**脚本自己的错 8 条**
(点名写错 6 条;E12 放错了脚本 —— 它点名的测试文件不在那份脚本的 `TESTS` 里;E3 是被残留盖住)⇒ 改准;
**等价变异 2 条**(`N4` / `P4`:同一条判据写了两处,去掉其中一处没有任何测试变红)⇒ 把不起作用的那一处从源码去掉
(`relativeTimeOf` 的 `Math.max(0, …)`、地址层重复的 `.filter(archivedAt === null)`),变异退役并记理由。
另加 2 条新变异(草稿落成之后回执计时器停了 / 不在对话页时地址参数不作数),各配一条新用例。

#### 变异脚本台账(这一批动过的 12 份;数字以「循环内复原之后」的整份重跑为准)

| 脚本 | 条数 | 结果 |
|---|---|---|
| `mutation-conversation-stream.py`(新) | 42 | 42/42 |
| `mutation-conversation-store.py`(新) | 28 | 28/28 |
| `mutation-conversation-page.py`(新) | 50 | 48 红 · 退役 2(等价变异) |
| `mutation-bm-page.py`(随迁) | 63 | 45 红 · 退役 18 |
| `mutation-stream-cards.py`(随迁) | 8 | 8/8 |
| `mutation-chat-no-persona.py`(随迁) | 5 | 5/5 |
| `mutation-interrupt-stop.py`(随迁) | 26 | 26/26 |
| `mutation-long-turns.py`(随迁) | 51 | 51/51 |
| `mutation-projects-page.py`(随迁) | 40 | 40/40 |
| `mutation-conversation-runtime.py`(随迁) | 42 | 42/42 |
| `mutation-conversations.py`(随迁) | 46 | 46/46 |
| `mutation-bm-read-faces.py`(随迁) | 23 | 22 红 · 退役 1(M17) |

- **删除**:`.probe/mutation-bm-stream.py` —— 它钉的 `tests/web/bm-stream.test.ts` 与拼流逻辑一起退役
  (25 条锚点全部找不到);对应的判据由 `mutation-conversation-stream.py` 的 42 条接手。
- **重构之前就已经失效、这一批没碰的**(不夹带;锚点数是 2026-12-06 用 AST 静态核的):
  `mutation-provider-brake.py` 6 · `mutation-wave0b.py` 4 · `mutation-wave2e.py` 4 · `mutation-text-budget.py` 2 ·
  `mutation-duties.py` 1(K3)· `mutation-own-kit.py` 1(F18)· `mutation-artifact-view.py` 1(`components/chat/StreamCards.tsx`
  早就搬走了)。`wave2d` / `wave5` / `batch0` / `inspector` / `members-board` / `model-catalog-overrides` 的形状没有逐一核完。
- **九份随迁脚本的数字没有一个是从别处转述的**:原先派去跑它们的三个子代理 17:06 前后撞了 provider 的五小时
  额度上限、随会话一起没了(运行结果丢失)⇒ 主会话在仓库上串行重跑:修复之前一遍(九份),走查两处修复落到仓库
  之后、**钉的实现或测试清单被这次改动碰到的八份**再跑一遍(上表记的是后者;`conversation-runtime` / `conversations`
  钉的实现没被碰到,取前一遍的数字)。
- **第一遍抓到两处脚本自己的毛病**(都不是「改测试去迎合」):`mutation-bm-page.py` 的 `P4` 漏网 ——
  **44 红 / 退役 18 / 漏网 1**:它只拆左栏那一处 `onOpenConversation`,而哨兵写的 `toContain` 只要还剩对话页那一处
  就成立 ⇒ 哨兵改成数出现次数(`toHaveLength(2)`),重跑 45 红;`mutation-bm-read-faces.py` 的汇总**不打印**
  只留在 `RETIRED`、已经从清单里拿掉的条目(`M17`:循环根本走不到)⇒ 「退役 0 条」是一句假话 ⇒ 先入账再循环。

#### 无头浏览器走查抓到的两处(都修了,各带回归与变异)

怎么走的:沙箱里构建一份 `dist`,起一个**一次性的实例**(数据目录 = 用户库用 `sqlite3 .backup` 取到 /tmp 的副本 +
合成数据;假的 provider key ⇒ 每一轮都被 401 拒掉,**零 token**;临时工作根),无头 Chrome 经 CDP 操作,每一步量
输入区在不在视口里(1280×800 与 900×800)。共 38 项核对:裸地址落到最近一条、点开项目对话(页头带「项目详情」
链接)、归档与取回、「+ 新对话」发出第一句才建行、行动区展开一行提问、从对话页头进项目详情再回来、项目列表
每一行带着它的项目对话地址、旧地址重定向、库里没有的对话如实说、窄屏输入区仍在视口里。

1. **整页加载 `#/chat?project=X` 把人拽去了项目页**(项目存在、有项目对话):地址对齐那一处拿「没在加载」当
   「项目列表读到了」,而页面刚打开、还没开始取的那一帧它恰好为真。单测一直绿 —— 它们直接喂现成的
   `projectsLoaded`。修法见上面第 2 条;回归 + 变异 P12–P16(5 条)。
2. **库里没有的对话,页头写着「新对话」**(`#/chat?conversation=c_nope`;消息区是「对话读不到:对话不存在」):
   `meta === null` 让 `meta?.title === undefined` 同样成立,被捎带成了「草稿刚落成、标题还没到」。修法见上面
   第 4 条;回归 + 变异 N13 / P17 / P18(3 条)。⚠️ 这一步第一遍走查时**只记了事实、没下判据** —— 是回头读
   走查日志才发现的,复查时才补上三条核对。

两条教训:**「还没取到」不是一个状态,别拿任何一个现成的布尔量去顶替它**(两处都是「没有名字 / 没在加载」
被读成了另一个具体状态);**单测喂的是终值,整页加载的第一帧只有真浏览器走得到**。
走查里看到、没动的:provider 出错时消息区把供应商的原话整段上屏(「供应商鉴权失败(HTTP 401)…原文:…」),
后面跟着一句「已切到备用 provider,请重发一次」—— 如实,但生硬。

#### 退役的测试(如实记)

| 旧 | 去向 |
|---|---|
| `tests/web/bm-page.test.ts`(59 条,钉「一条跨项目的流」的拼装 / 发给谁 / 项目指针) | 留 43 条(页头、行动区、左栏、对话面不出现角色名的接线哨兵);拼流那部分随形态退役,行为判据迁进上面几份 |
| `tests/web/bm-stream.test.ts`(33 条) | → `conversation-stream.test.ts`(33 条,判据一条条迁、只换键) |
| `tests/web/bm-stream-surface.test.ts` | → `conversation-stream-surface.test.ts` |
| `tests/web/intake-user-echo.test.ts`(6 条) | → `conversation-draft.test.ts`(11 条) |
| `tests/platform/intake-live.test.ts`(4 条) | 删;判据并进 `conversation-runtime.test.ts`(按对话的运行态读面) |
| `tests/platform/session-index-http.test.ts`(7 条) | → `project-sessions-http.test.ts`(7 条:只剩项目内那份只读清单) |
| `tests/platform/bm-read-faces.test.ts` 的跨项目那一段 | `GET /api/bm/messages` 退役;单条对话读面的预筛与两个方向的游标留着 |
| `tests/platform/deliverable-session.test.ts` ① | 随「另开一条」(`POST /api/projects/:id/sessions`)退役 |
| `tests/web/usage-api.test.ts` 的「接待会话走 `/api/intake/usage`」 | 退役(已知缺口,见下) |

### ⚠️ 几处容易读错的地方

- **「忙」的粒度没变**(批 3 的说法照旧):挂同一个项目的两条对话共用一把闩。界面按对话分事件,**不等于**
  两条对话能同时各跑一轮 —— 在交付对话里那一轮正跑着时,项目对话的输入区同样是「在回答」。
- **历史里的「等你 N」不是这条对话的未读数**:它是那条对话挂的**项目**此刻有几件事等你表态(待答 + 待验收),
  读项目列表的计数;未读点才是这条对话自己的(`unread`)。两个数各说各的,不合并。
- **裸地址 `#/chat` 不是「新对话」**:它是最近的一条。要新对话得点「+ 新对话」(地址 `?conversation=new`)。
- **归档不是删除**:归档的对话不出现在分组里(单独一组、默认收起),在归档的对话里开口会取消归档(批 3)。
- **`turns` 不是「所有对话的消息」**:它只是当前这条的。旧版那条跨项目的流(`bmStream.ts` 的拼流部分)已经删了,
  别照着旧测试去把它找回来。

### 还没做的(如实记)

- **没有与真 SDK / 真模型实测**(同批 3):立项之后界面的衔接、补话、续跑在真机上都还没走过一遍。
  真模型冒烟开跑前先问用户。⚠️ 走查用的是假 key:**界面的形态走过了,模型真的回话之后界面怎么衔接没有走过**。
- **没挂项目的对话的用量没有读面**:`GET /api/intake/usage` 退役后没有替代。顶栏那个 Σ 读的是 `usage_recorded`
  事件(连接域,还在);项目页「成本」段只覆盖挂了项目的。
  (⚠️ 2026-12-07 仍没做:端点好加,**放在哪一屏要先定** —— 见文末「收尾批 · 走查结论与提议」第 10 条。)
- **回合级的 `error` 事件只带 `projectId`**:同一个项目的两条对话(项目对话 / 交付对话)之间分不开 ⇒ 前端按
  「当前这条对话挂的项目」认,在交付对话里时项目对话那一轮的错误也会在这里显示。要改得动服务端的事件形状,没动。
- **地址点名了一个库里没有的对话时,输入区没有先挡**:页头与消息区如实说了「对话读不到」,但输入框还能发
  (服务端会拒:`not_found`,不会错投)。要挡得给输入区多一种「为什么不能发」的理由,没有夹带。
- ~~**其余 29 份变异脚本没有补「循环内复原」、没有重跑**(见上)。~~ ✅ 2026-12-07 更正并补完(见文末「收尾批」)。
- **上线不可逆**:同批 3(043 + 044 之后旧构建读不懂新类别 / 新列)—— 重启活实例之前先备份库,且要用户点头。
  ⚠️ 写这一批时活实例(2026-12-05 20:45 起的那个进程)**没有重启**:它跑的是批 3 之前的服务端代码,
  它托管的前端却已经是新的(`/opt/homebrew/lib/node_modules/sansheng` 是指向仓库的软链)—— 这个组合
  没验证过,别拿它当现状。




⚠️ 2026-12-05 起这份仪表盘住在**项目详情的「概览」分段**(`features/projects/ProjectOverview.tsx`);
`routes/ProjectDetail.tsx` 已拆成概览 / 记录两个文件(2026-12-07 起它们都在 `features/projects/`)。下面的判据一个字没变。

**症状**:项目页**重复列**了工作项、提问、变更、阻塞 —— 与工作项页、成员页是**三份渲染、三份加载态、三份空态措辞**。
更要命的是「**最要紧的那件事**」这件事**没人判** —— 四段清单平铺,读者要自己比。
而平台手里明明有全部结构化事实(哪些阻塞是高危的、哪些问题在等甲方、哪些交付物还没验收)。

**两份新文件**:`web/src/lib/dashboard.ts`(判据,纯数据)· `web/src/components/dashboard/DashboardCards.tsx`(排版)。

**五条判据**

1. **「最要紧」是排序,不是评价** —— 档位顺序**写死一处**(`PRIORITY`):
   `next_unreadable` → `next_high_blocker` → `next_waiting_client` → `next_waiting_acceptance`
   → `next_stalled_work` → `next_running` → `next_none`。
   判据**全部来自库里读到的状态**,一条也不来自模型。
2. **读不到 ≠ 没事** —— 运行态读不到时第一档是 `next_unreadable`,**不是** `next_none`。
   症状最轻的写法是「此刻没有待办」—— 那是一句**自信的假话**
   (与 `ProjectLiveView.runtime = "unavailable"`、`DataState` 四态同源)。
3. **计数不许自己数** —— 数字读服务端算好的 `detail.counts`。
   自己数一遍会与左栏的徽标**漂开**,而「两个地方显示不同的数字」是最难查的一类病。
4. **一个实体只渲染一处** —— 项目页**删掉「工作项」那一段**;工作项**只住在工作项页**
   (那边有图、有依赖、有推进图)。⇒ 项目页在删掉清单之后**唯一**的「活儿」视图是
   **阻塞卡里的关系栏**(`subject={{ kind: "blocker", blocker: b }}` ⇒ 「它卡住的环节」)。
5. **每一张卡都是地址** —— 真 `<a href>`(右键复制 / 中键 / 后退三件全靠它);
   阻塞那张卡**必须带项目 id**(`projectLocation`),否则那是**半个地址**。

⚠️ **档位名带 `next_` 前缀是有意的** —— `web/src/lib/orgState.ts` 的派生状态里
**已经有** `waiting_client` / `unreadable` 两个同名键(那是「组织运行态」那一套)。
两套**不同的**状态机用同一批词 ⇒ grep 一次出来两个意思 ⇒ 前缀把它们隔开。

⚠️ **搬走一整段会有两个副作用**(两处都改了判据,不是仪器):
① `acceptance-dock.test.ts` 的「待验收计数留着」原来 grep `detail.counts.pendingAcceptance`,
   落点搬进仪表盘后写法变成 `detail?.counts.…`(因为 `useMemo` 跑在空值守卫**之前**)
   ⇒ 判据改成正则认两种写法,并在测试里写明**为什么改**;
② `annotation-budget.test.ts` 的 `work.status` 词汇条**没人读了**(7-E 的复发:搬走一整段 ⇒ 读者也走了)
   ⇒ 读者**搬到工作项页**(工作项现在只住在那儿),而不是删条目。

**回归**:`tests/web/project-dashboard.test.ts`(20 条)· 变异 `.probe/mutation-dashboard.py`
(**10 条全部实测变红**:M1 读不到当没事 · M2 严重度判据去掉 · M3 已解决也算未解决 ·
M4 地址丢项目 id · M5 档位顺序换 · M6 「没有」编一件充数 · M7 计数自己数 ·
M8 工作项列表复活 · M9 页面自己判档位 · M10 卡片不是链接)。
**基线 2366 passed / 124 files**。

## 领域模型重构批 5:业务经理能办任何一个项目的事 + 翻得到自己的历史(2026-12-06 · 工具 + 提示词)

**批 2–4 让对话归业务经理、挂的项目可空;这一批让它在任何一条对话里都办得了事、也想得起以前谈过什么。**
在此之前的规则是「没挂项目的对话只给三项能力」(立项 / 两条记忆,`harness/authorize.ts` 的 `INTAKE_CAPABILITIES`)
⇒ 甲方新开一条对话问「上次那个项目怎么样了」,它连 `project_read` 都调不了,而任务正文里写着「要细节用
`project_read`」(`runtime/projectContext.ts`;调了就被拒);界面上有对话历史,而它的每条会话只记得自己那一条。
**这一批只动业务经理;其余四个角色一字没改。**

### 做了什么(每条都能对着代码核出来)

1. **一次调用挂在哪个项目,只有一处判据**(`runtime/callProject.ts`,纯函数):面向甲方的角色(只有业务经理)
   的调用,参数里的 `projectId` 优先,其次这条对话挂的项目。项目存在不存在、它是不是成员、那个项目还在不在
   进行中,**都不在这里判** —— 那是 `buildToolContext` 与 `scopeGateAtCall` 的事(各只有一处)。
   其余四个角色:`clientFacing === false` ⇒ 参数原样透传、项目就是对话挂的那个(`resolveCallProject` 第一行)。
2. **交给 SDK 的工具定义**(`withCallProjectArg`,只对业务经理的会话):项目内工具统一一个可选 `projectId`。
   三种情况 —— 原本没有的**多一个**;**自己声明的 15 个**不重复加、只把说明换成同一句(原件写的是「缺省 = 当前项目」,
   没挂项目的对话里没有「当前项目」,那句话会让它不带);**不用项目的工具原样**(立项 / 列项目 / 记忆 / 翻对话 ——
   它们没有项目可挂)。⚠️ `TOOL_INDEX` 里的原件一个字节不动:角色简报(`tools/briefs.ts`)与 `GET /api/harness` 读的都是原件。
3. **会话包装层只接线**(`agentRuntime/pi/session.ts` 的 3.0 那一段):解出项目 → **按那个项目**组装 ctx
   (不存在 / 不是成员 ⇒ 如实拒,并附下一步)→ **按那个项目把 scope 门再过一遍**(`scopeGateAtCall` ——
   与求解期是同一个函数,不另写一份)。会话的工具面是按「这条对话挂的项目」算的,被点名的那个项目还在不在
   进行中,它没算过 —— 不重过的话,从一条进行中的对话就能往一个已收口的项目里写东西。
4. **求解期的规则 0 换了**(`authorize.ts` 的 `scopeGateAtSolve`):没挂项目时业务经理**不收窄**;其余角色仍只拿
   不用项目的那三项(它们今天不会在没有项目的上下文里建会话,留着是纵深防御)。**`tools/registry.ts` 的 `dispatch()` 第 2.5 步**:这次调用没有项目时,业务经理看 `isProjectFreeTool` —— **按工具登记**
   (`PROJECT_FREE_TOOLS`:`project_list` 与 `project_read` 共用 `project.read`,按能力放行会连带放开后者);
   其余角色仍看 `isIntakeCapability`(能力级)。拒绝说清下一步:先用 `project_list` 查到 id,再带上 `projectId` 重试。
5. **两个新工具**(`tools/conversations.ts`,能力 `conversation.read`,只给业务经理):`conversation_list`
   (有过哪些对话:哪一种 / 挂的项目 / 最后一句的时间与开头;可按项目筛,缺省不列归档)与 `conversation_read`
   (一条对话的来回;分页,游标 `beforeAt` + `beforeId` 成对)。三条纪律:
   - **列表与正文分开**(与 knowledge / blackboard 同一条粒度纪律);
   - **读的是「甲方屏上看得到的」行**(`isExchangeRow`,行级纯函数):先用与前端那条流、HTTP 读面
     `GET /api/conversations/:id/messages` **同一个预筛**取窗口,再逐行过一遍 —— 过程行(`tool` / `thinking`)、
     行首 `[未播报]` 的工作记录、内部待办叫醒的回合都不算。预筛是前端判据的**超集**:不再过一遍的话,模型会把
     工具结果读成「我当初跟甲方说的话」。窗口按预筛翻页、攒够为止(一个忙碌的项目对话里头一页滤完可能一句不剩);
   - **工具层不拼标题**(页头的标题只有 `transport/views.ts` 一处;工具给的是原料:服务端给的标题 / 项目名 /
     甲方第一句的开头)。
6. **没挂项目的对话,任务正文里列最近谈过的对话**(`renderProjectContext` 的 `renderRecentConversations`):
   最多 8 条没挂项目的对话,只摆标题与最后一句的时间(正文要它自己用 `conversation_read` 读);**脚下这条不列**
   (`runTurn` 把 `sessionId` 交给它 —— 不排掉的话,它会在「你以前谈过的」里读到正身在其中的一条,而它并不知道
   自己这条对话的 id);一条都没有整段不出现。项目清单那一句从此是真的:`project_read`(参数 projectId 填 `<id>`)
   —— 在那之前它写着「用 project_read」,而那个工具根本不在没挂项目的对话的工具面上。
7. **提示词单元三份**(`business_manager.core` / `.align` / `.protocol`):「接待会话」那套说法全部换成「这条对话
   没挂项目」;写明项目内工具带 `projectId`、id 先用 `project_list` 查、已收口的项目里只剩「读」和「开下一个版本」、
   翻历史用哪两个工具。⚠️ **提示词单元是落盘的副本**:你的实例要到成员页的角色 harness 卡里「恢复出厂」
   (三份业务经理单元)才吃得到这一批 —— 平台不会替你改,也没有「出厂有新版」的提示。
8. **登记与文档**:工具 54 → 56、能力 44 → 45;两份设计文档的联合 / 展开表 / 计数 / 矩阵 / 业务经理 ceiling 与
   出厂 allow 同步(`design-conformance` 45 条全绿、`check:design` E1–E14)。设计 1 §9.3(「第一个项目之前:接待会话」)
   顶上加了「已被批 2–5 取代」的更正,正文在批 6 按新模型重写。

### 写哨兵时抓到的三处(都是这一批自己写出来的,已修,各有变异钉着)

1. **不用项目的工具也被包了 `projectId`**:统一包装原来不分工具,连 `project_open` 都多出这个参数,而参数说明写着
   「这条对话没挂项目时**必须带**」⇒ 第一个项目都没建的那条对话里,模型只能去编一个 id(然后被拒)。
   对着 `project_open(projectId?)` 这个形状看到的(变异 W1)。
2. **`conversation_read` 分页取错一头**:跨页累计的行没按时间排、又从头切 ⇒ 返回「最旧两条」却写着「还有更早的」。
   分页那条用例第一遍就红了(变异 C6 / C7)。
3. **过程行会混进「你说的话」**:预筛是前端判据的超集,甲方触发的回合里 `tool` 行也放行(变异 C1 / C2)。

### 判据(哨兵 + 真跑的变异)

- **新哨兵(平台)**:`tests/platform/call-project.test.ts`(**19** 条,纯函数:工具定义怎么包 / 这次调用挂哪个项目 /
  被拒后的下一步)· `tests/platform/bm-cross-project.test.ts`(**44** 条,端到端 —— 过**真的会话工厂 + 真的 SDK
  适配壳 + 真的派发器 + 真的工具**,只有 SDK 那一层是假的):跨项目读与写落在点名的项目上 / 没带被拒并指路 /
  不存在被拒 / 不是成员被拒 / 已收口与已暂停的项目读在写不在 / 不用项目的六个工具不带参数就能调 /
  其余四个角色一字没改 / 两个新工具(行级判据的全组合矩阵、分页、忙碌对话、截断、筛选)/ 最近谈过的对话
  (含 `runTurn` 那条接线)/ 提示词单元与新规则对得上 / 能力表里的每个平台工具都真的登记在注册表里。
- **老测试随迁(判据一条没丢)**:`authorize`(60,条数没变)· `session`(23 → 26)· `tools`(70 → 73)· `client`(30)· `tool-briefs`(10)·
  `dispatcher`(71,条数没变)。`dispatch()` 第 2.5 步的三个方向各一条:业务经理的拒绝指路 / 其余角色仍是旧说法 / 「不用项目的工具」
  名单只对业务经理生效。
- **变异(2026-12-06 实测)**:新脚本 `.probe/mutation-bm-cross-project.py`(**58 条:58 红** + 1 条等价变异退役(S8);循环内复原、每条点名是哪条测试变红)。
  **第一遍是 51 红 / 7 条没咬合(W3 / W10 / S1 / A2 / A3 / R1 / K3)** —— 没有一条是「改测试去迎合」:两条是我点名点错了(W3 / A3:变异其实被别的用例抓住了,只是不在我点名的那条上),
  五条是**判据真的不够**(W10 / S1 / A2 / R1 / K3):其余角色的「下一步」要在「会话建好之后被移出项目」那条路上
  才观察得到;「project_open 没有 projectId」单独一条抓不到「不包」(要有一个**只有被包才有**的工具);
  「不用项目的工具原样」是按名单自己循环的,名单少一项它也跟着少(要单独钉「列项目必须在名单上」——
  否则是个死结:拒绝叫它先用 `project_list` 查,而 `project_list` 自己就被拒);拒绝里只查 `project_list`
  这个词不够(回灌的名单里本来就有它,要查**正文**里那句指路);注册表 ↔ 能力表原本没有一条「声称的每个平台工具
  都真的登记了」的哨兵(只有按能力的 `capabilitiesWithoutTools` 与手数的 56)⇒ 补了。补完 7 条逐条重跑全部变红。
- **旧脚本靶文件被这一批碰到的 48 条重跑**(一条一次进程):`mutation-long-turns` 19 条(R1 / T13 / W1–W11 / S1–S3 /
  L1–L3 —— `turn.ts` 那一行 `renderProjectContext` 调用与 `session.ts`)· `mutation-own-kit` 23 条(L1–L5 / T1 /
  F5–F28 的一部分 —— `projectContext.ts` / `turn.ts`)· `mutation-duties` 4 条(K20 / K21 / C1 / C2)·
  `mutation-multica-borrow` 2 条(M1 / M2):**48/48 实测变红**(19 / 23 / 4 / 2;每条都是 Failed Tests 级的红 ——
  这四份脚本自己就不认 Transform failed / Failed Suites)。跑完拿 `rsync -rnc` 对着跑之前的快照逐字核对:0 个文件不同。
  这四份旧脚本仍是「`finally` 里整批复原」的模板 ⇒ **一条一次进程**(每条都从干净的树出发,不留残留)。
- **审计旧脚本锚点时发现两处失配,先于领域模型重构就存在**(`7b7c9f4` 上同样对不上,不是这几批弄的):
  `mutation-own-kit.py` 的 F18(`host/serve.ts` 里那一行已经不在)与 `mutation-duties.py` 的 K3
  (`tools/duty.ts` 里那句出现了两次)—— 没修,记在这里。

### ⚠️ 几处容易读错的地方

- **「带 `projectId`」只对业务经理生效。** 其余四个角色带了也原样透传给工具:`board_list` / `board_write` 自己那道
  「本次会话属于项目 X,不能往 Y 写」照旧拦;**但另外 13 个自带 `projectId` 的工具没有那道闸**(见下面「还没做的」)。
- **求解期放行 ≠ 调用期放行。** 没挂项目的对话里业务经理的工具面是完整的;一次调用最后挂在哪个项目、那个项目还在不在
  进行中,是调用期的事(`scopeGateAtCall`)。
- **`conversation.read` 不是项目内能力**:它不在任何 project-scoped 前缀里 ⇒ 挂在已收口项目上的对话照样读得到。
  `conversation_list` 自己声明的那个 `projectId` 是**筛选条件**(「只列挂在这个项目上的对话」),不是「挂在哪个项目上」。
- **「不用项目的工具」是按工具登记的名单,不是从能力推出来的**:名单上的工具必须真的不读 `ctx.project`
  (端到端那六个逐个调过)。改名单要同时过 `call-project.test.ts` 的全量不变式。
- **拒绝里的 `alternatives` 与正文说的是两件事**:正文叫它「带上 projectId 重试」,回灌的名单是「现在不带参数也能用的」。

### 还没做的(如实记)

- **其余四个角色的 `projectId` 没有统一校验(先于这一批存在;这一批按方案「一字不改」没有动)。** 16 个工具自己声明了
  `projectId`(`conversation_list` 的那个是筛选条件;其余 15 个写的是「缺省 = 当前项目」):`board_list` / `board_write`
  有「不能往别的项目写」那道闸;**另外 13 个**
  (`project_read` / `project_update` / `project_close` / `work_create` / `work_list` / `blocker_open` / `blocker_list` /
  `change_propose` / `change_list` / `ask_list` / `convene` / `wakeup_create` / `wakeup_list`)对非业务经理角色是
  「参数指向哪个项目就读写哪个项目」,不校验成员。今天五个角色在每个项目里都是成员(`ensureProjectOrg`),
  所以实际暴露面是「跨项目」而不是「进不去的项目」;要收口的方向是把 `resolveCallProject` 那一套推广到全部角色
  (按参数解项目 + 成员校验 + 按那个项目过 scope 门),得单独一批、带自己的哨兵 —— 没夹带。
  ✅ **2026-12-07 收尾批已做**,取的方向比这句话更窄也更对:**其余四个角色一次会话属于一个项目**,调用参数里
  点名了**别的**项目 ⇒ 拒(`runtime/callProject.ts` 的 `resolveCallProject` 一处守全部);它们不需要跨项目。
  见文末「收尾批 · 补掉的缺口」①。
- **没挂项目的对话里 MCP 仍是零个 server**(`mcp/solve.ts` 的 `solveMcpFor` 在 `project === null` 时按「intake」返回空解 ——
  它是**按会话**解的,不看每次调用的 `projectId`):从没挂项目的对话里点名一个项目办事,拿得到那个项目的平台工具,
  拿不到给它那个角色的 MCP 服务(以及自己仓库里的 MCP)。那条「接待阶段不连外部系统」的界线是有意留的,没顺手放开。
  ✅ **2026-12-07 收尾批已做**:业务经理在没挂项目的对话里**照它的授权解**(那种「只给三项能力」的模式已经不存在);
  其余四个角色仍是零。见文末「收尾批 · 补掉的缺口」②。
- **没有与真 SDK / 真模型实测**(同批 3 / 批 4):模型看到多出来的 `projectId` 会不会带、被拒之后会不会照着指路自纠、
  新开一条对话时会不会去翻历史 —— 都只有假会话层面的证据。真模型冒烟开跑前先问用户。
- **提示词单元要人点「恢复出厂」**:落盘的副本不会自己更新,平台也不提示「出厂有新版」(见上面第 7 条)。
- **旧词「接待会话」还留在约百处注释、日志标签与纵深防御的文案里**(`requireProject` 的失败说法、`authorize.ts` 给
  其余角色的拒绝说法、`serve.ts` 的日志称呼):模型实际看得到的说明里已经没有它;它随 `session → conversation`
  改名一并清 —— 而改名要先定名(批 6 一节),所以还没清。
- ~~**其余 29 份变异脚本仍然没有补「循环内复原」**(同批 4;这一批只把靶文件被碰到的 48 条一条一次进程重跑了)。~~
  ✅ 2026-12-07 更正并补完(见文末「收尾批」)。
- **上线不可逆**:同批 3(043 + 044 之后旧构建读不懂新类别 / 新列)—— 重启活实例之前先备份库,且要用户点头。
  ⚠️ 写这一批时活实例**仍然没有重启**(跑的是批 3 之前的服务端代码,托管的前端是新的)。
- **基线**:**3617 passed / 4 failed / 196 test files**(批 5 提交前实测;批 4 是 3549 / 3 / 194 —— 多 69 条 =
  `call-project` 19 + `bm-cross-project` 44 + `session` 3 + `tools` 3,多 2 个测试文件)。4 条红里 3 条是 model-catalog;
  第 4 条是 `d1-d4-parallel-projects` 的 ③b:提交前跑的几遍全量里它都红了,**同一时段在批 4 的提交 `8e93b07`
  上跑的两遍全量同样红**(3548 / 4)⇒ 不是这一批弄的;当场单跑 11/11 绿。它断言的是「B 的聊天回合在 A 那段
  500ms 之内结束」—— 全量并行时这一句不成立。

## 领域模型重构批 6:文档收尾(2026-12-06 · 只动文档,行为一个字没改)

**这一批只有文档。** 五批代码落地之后,三份文档还叠着「进行中」的更正批注;这一批把它们按现状收拢 ——
事实以代码为准,每一条仍然能用一条命令核出来。

### 做了什么

1. **`docs/DOMAIN-MODEL.md`(事实底稿)整体重写**:§1 模型图 + 一句话模型
   (`对话 ──(挂在哪个项目,可空)──▶ 项目`)、§3 闭集(`TriggerTodoKind` 那一行 18 → **23**,其中进甲方通道的 5 个;
   加「路由 / 项目分段」一行)、§4 动线(刹车双轴、看门狗三道闸;新增第 10 条「业务经理跨项目」)、
   **§5 页面契约表**(全局壳 / 业务经理页 / 项目 = 列表 + 详情六个分段 —— 每段的数据源对着 `web/src/lib/data.ts`
   的 hook 逐个核过)、§7「存在但没有读者」(**73 条路由逐条对 `web/src` 的路径字面量**:没有读者的 9 条 =
   `GET /api/projects/:id/sessions` + MCP 端点族 8 条前端零包装)。
2. **`docs/DESIGN-PLATFORM.md` §9.3 按新模型重写**(「第一个项目之前:接待会话」→「项目之前与项目之间:没挂项目的
   对话」:六条 + 沿革 + 一条仍然成立的 SQLite 教训),外加 §2 实体表那一行、§8 草图注释、§9.4 开头一句。
3. **`docs/DESIGN-FRONTEND-V2.md` 按现状整理**:领域正典链、左栏按页面分、导航 3 项(沿革收成一句)、
   §6.1 目录写**现状**而不是目标、§7 批次表加「现状」列 —— ❌ 就是 ❌。

### 复核时抓到的、文档之前说错了的

- `TriggerTodoKind` 那一行停在 18(实际 23);「甲方可见」停在 3 个(实际 5 个:多了 `answer_client_message` /
  `duty_due`)。
- 「验收裁决无 GET 历史端点」只对了一半:`GET /api/projects/:id/deliverables` 每行的 `verdicts` **就是全量历史**
  (时间升序,改判一条不丢);只给最新一条的是 `ProjectDetail.recentDeliveryVerdicts`。
- 「关于页已知不实之处 7 条」早就不准(今天 11 条)⇒ 文档里不再写会漂的数,写数据的出处(`KNOWN_GAPS`)。
- 表名 `conversations` **是 001 的旧系统表名**(011 已 DROP;设计 1 §8 还记着当年 `CREATE TABLE IF NOT EXISTS`
  撞名静默无操作的教训)⇒ `session → conversation` 改名要不要沿用这个名字,得用户先定(见下)。

### 没做的(如实记)

- ~~**页面文件没搬**(`routes/Works.tsx` 2123 行 / `routes/Members.tsx` 930 行仍在 `routes/`)~~
  ✅ 2026-12-07 收尾批搬完(见本文件末「收尾批」一节);当时记的难度属实:一个路径 12 份测试 + 13 处脚本与文档。
  V2 设计书 §7 的「现状」列已随之改成 ✅(搬目录)/ ❌(拆文件)。
- **`session → conversation` 改名没做**:`sessionId` 一个标识符就在 13 个源文件 241 处 + 61 个测试文件里,
  另有两张表名(`project_sessions` / `session_messages`)与十几个 `…Session` 函数名;而 `session` 这个词
  **同时还指 SDK 会话**(`RuntimeSession` 端口 / 会话池),不能无脑全局替换;表名用不用 `conversations` 要用户先定。
  ⇒ 单独一批,带自己的迁移与哨兵。
- ~~**其余 29 份变异脚本仍没有补「循环内复原」**(同批 4 / 批 5)。~~ ✅ 2026-12-07 更正并补完(见文末「收尾批」)。
- ~~**旧词「接待会话」**仍在约百处注释里(随改名一并清)。~~ ✅ 2026-12-07 清完:源码 / 测试 / 脚本里不在「」里的清零
  (判据 `tests/platform/retired-terms.test.ts`);标识符 `INTAKE_*` 随改名那一批;文档里的历史叙述保留。

### 验证

只动文档 ⇒ 基线不变(**3617 passed / 4 failed / 196 test files**)。读文档的检查重跑过:`design-conformance`
45 绿、`check:design` E1–E14 绿、`theme-contrast` 14 绿(它从设计书里取色值)、读 `AGENTS.md` 的 23 份测试绿。

## 数据与存储

- 迁移在 `migrations/`:**007–010 建平台表**,**011 把旧系统的 7 张表 DROP**(`blackboards` / `conversations` / `messages` / `fragments` / `user_profile` / `agent_states` / `fragments_vec`),**012 接待会话**(重建 `project_sessions` 放宽 `project_id` 可空,已登记进 `INTENTIONAL_REBUILDS`),**013 排空器状态**(`works.review_state` + `dispatch_events` + `dispatch_attempts`,纯加法),**014 产出边**(`artifacts.work_id` + 一条部分索引,纯加法),**015 放宽 `dispatch_events.kind`**(加 `work_cancelled`;闭集**只能靠重建表**放宽,已登记进 `INTENTIONAL_REBUILDS`),**016 交付物 kind**(重建 `artifacts`),**017 交付会话**(`project_sessions.deliverable_artifact_id` + `channel`,纯加法),**018 `turn_usage` 表**(纯加法),**019 会话消息的封套**(`session_messages.origin_source` + `trigger_kind`,纯加法;两列各有自己的 CHECK),**020 `client_questions` 台账**,**021 `review_verdicts`**,**022 `session_messages.todo_kind`**(纯加法、**不建 CHECK** —— 取值域随 `TODO_KINDS` 变,闭集在读写两侧的 TS 里),**023 项目版本链**(`projects.version` + `parent_project_id`,`ON DELETE SET NULL`),**024 对话一等实体**(`project_sessions.kind` + `title`;`kind` **有** CHECK —— 两值闭集,与 022 相反),**025 交付物类型**(`artifacts.deliverable_type` + 一条部分索引,纯加法),**026 执行角色一分为二 + 交付物类型加 `code_service`**(⚠️ **重建两张表**:`agents` 的 role 闭集 4→5 值并改名 + `artifacts` 的 `deliverable_type` 闭集 1→2 值;两张都登记进 `INTENTIONAL_REBUILDS`),**027 工件正文落文件**(⚠️ **重建 `artifacts`**:`body TEXT` → `body_path` / `body_sha256` / `body_bytes` 三列 NOT NULL + `commit_sha` 可空;登记进 `INTENTIONAL_REBUILDS`。**它故意不走「建 _new → 拷 → 改名」**:没有数据要拷(用户明确「老数据全不要」),而改名法会让「`artifacts` 被多个迁移创建」这条登记**当场过期**;数据安全改由一条会响的前置检查承担 —— `CHECK (n = 0)`,非空库上**响亮失败并整体回滚**,而不是静默清空)。
**028 知识语料**(`knowledge_chunks` + FTS5 `knowledge_fts` + 三个同步触发器,
纯加法;设计 `docs/DESIGN-KNOWLEDGE.md` —— **只读检索语料,不是记忆**,见下),
**029 甲方的验收裁决**(`delivery_verdicts`:append-only,`verdict CHECK IN ('accept','reject')`
+ `note` + 两条索引;**纯加法、不重建任何表** —— 见下「甲方验收」一节),
**030 语料分级**(`knowledge_chunks.tier`;**纯加法、可空、不建 CHECK**,与 022 同一条先例
—— 取值域在读写两侧的 TS 里;`PRAGMA table_info` 实测列已加),
**031 项目级验收判据**(`projects.acceptance_criteria` JSON 数组,纯加列;详见下「multica 借鉴批次」),
**035 执行日志**(`turn_events`:回合逐事件轨迹,`turn_id` 分组 + `seq` 单调;
可空性与外键**逐列照抄 018** 的裁决,FK 边数 +1 的账记在迁移文件头),
**036 忙时排队**(`queued_client_messages`:忙时甲方的话**不再拒收**;
`message_id` 有 FK(正文只存 `session_messages` 一处),`session_id` 刻意无外键),
**037 工作项级验收判据**(`works.acceptance_criteria`,与 031 同形;质检逐条对照),
**038 结构化唤醒**(`wakeups`:`at`/`every` 两种,闭集在 TS;**取 multica issue_wakeup 的时间轴子集**,
cron 与条件唤醒如实不做)。
**039 职责**(`duties` + `duty_runs`:一摊常设的事 + 每一轮功课的记录;一条职责 = 一个长期项目
(工作间)+ 一条职责记录;节奏 / 状态 / 一轮的状态三个闭集都在 TS;详见「职责」一节),
**040 自己的仓库与经验库**(`agent_notes` + FTS5 `agent_notes_fts` + 三个同步触发器:一个角色自己的条目,
**直接存正文**(条目本身就是内容,别处没有一份原文可指 —— 与 028 的「只存偏移」相反);
`agent_tool_disables`:人踩的刹车。两张都引 `agents`(CASCADE),`agent_notes` 另引 `projects`(SET NULL);
取值域闭集在 TS、不建 CHECK;详见「自己的仓库与经验库」一节),
**041 交付物放到飞书**(`deliverable_publications`:交付物 → 飞书文档,append-only,
`status='ok'` 才算「已放到飞书」;`project_doc_folders`:每个项目在飞书里的文件夹。
两张都引 `projects`(CASCADE),前者另引 `artifacts`(NO ACTION:删交付物不抹掉
「它被放到过飞书」这件事,与 029 对裁决的处理同一条理由)与 `agents`;
取值域闭集在 TS、不建 CHECK;详见「交付物放到飞书」一节),
**042 交付物分两种**(`artifacts.audience` 一列:client | internal | NULL;**纯加列**,
不建 CHECK —— 取值域闭集在 TS)。`NULL` = 没声明 ⇒ **按 client 处理**(旧行为,
向后兼容:判错方向要让甲方**看不见**东西,而不是凭空多出验收项);
详见「交付物分两种」一节)。
- ⚠️ **`artifacts.work_id` 一条边承载两个语义**(「产出」∪「关于」,migration 014):执行角色写 `evidence` 是产出,质检把 `review_finding` 挂到**被审的那条**上是「关于」。取「这条工作项交付了什么」必须自己区分(`runtime/execution.ts` 用 `work_id` + 作者 + `kind ∉ ABOUT_ONLY_ARTIFACT_KINDS` 三条判据);**不要删那些边** —— 它是 `review_finding` 唯一能表达「审的是哪一条」的地方。
- `artifacts` 直接挂项目 —— **没有 blackboard 容器层**。记忆在 `memory_fragments` / `memory_profile`,不是 `fragments`:`fragments` 是旧名字,001 已占用。
- 平台表**不得复用旧表名**:`CREATE TABLE IF NOT EXISTS` 撞名时静默无操作,新表根本建不出来(见下 §三类静默失败)。加表前先 `ls migrations/` 查名。
- 外键一律指向 `agent_id`,不存 `role` 字符串 —— 角色属性只有一处真相。
- 存储形态可替换:上层只依赖 `src/platform/memory/port.ts` 的 `MemoryPort`;甲方通道同理走 `src/platform/client/port.ts` 的 `ClientChannel`。

### 工作区:每项目一个仓,库里只存索引(2026-10-08 大批次)

**用户五条裁决**:① 按**项目**分文件系统(不按角色);② **不做归档动作**,用 git 管这个目录;
③ **数据库不存真实内容,只存索引**;④ `code_service` 直接**复用项目仓**(不再有独立仓库);
⑤ 交付口径 = 交付物是 `services/<name>/` 这个**构建上下文**,整仓对甲方可见(**透明交付**)。
配套约束:老数据一条不要 ⇒ **没有迁移、没有回填、一步到位**。

```
<workRoot>/projects/<projectId>/     ← 一个项目 = 一个 git 仓库
├── .gitignore / README.md           ← 平台在 project_open 时写并首次提交
├── artifacts/<id>-<slug>.<ext>      ← 工件正文(索引 body_path 指向这里,平台写)
├── work/<workId>/                   ← 派发工作项时建;绝对路径写进任务提示词
└── services/<name>/                 ← 代码服务(Dockerfile 在这里)= code_service 交付物
```

- **`sessionCwd(projectId)` 无条件**返回项目根;`isolateProjectCwd` 参数**已整个删掉**
  (接待会话 `projectId === null` 仍留工作根、不建仓)。全仓 grep 该名字只剩注释。
- **归属由 git 承载**:平台在**回合边界**做 housekeeping 提交(成功/失败/超时/被中断**四条路都做**),
  author = 角色中文名(`ORG`);次序 = 索引向盘收敛(重算 sha/bytes)→ 提交 → 按「HEAD 里有这条
  路径且哈希一致」回填 `commit_sha`。agent 自己提交代码(编码工要先提交服务目录,
  否则 `code_service` 的第 ⑦ 条会拒 —— 见上)。
- **提交失败 / 有文件没进版本库 ⇒ 可见**(`reportWorkspaceProblem` → 一条 `system` 平台通知,
  首行前缀 `⚠️ 工作区`,**同一条只播一次**)。闸门挡下的东西**不许静默**:秘密
  (`.env` / `*.key` / `*.pem` / `secrets/`)与超大文件(> 10 MB)**不提交**并逐条报出 ——
  交付口径是整仓可见,所以「没进去的」与「进去了的」必须长得不一样。
- **读面 `GET /api/projects/:id/workspace`**(`WorkspaceView`)= 盘上有什么 + 索引引用了什么 +
  两边对不对得上。**`runtime: "unavailable"` 是读不到根目录,不是空目录**;
  `missing`(**库里有、盘上无**)必须**逐条 `statSync`** 算出来 —— **不许**拿「本次遍历有没有列到它」
  当判据:遍历有深度 3 层 / 500 条上限,到界时一个真实存在的文件会被报成 missing,
  那是一句**自信的假话**(`tests/platform/workspace-scan.test.ts` 有两条负样本 + 变异自检钉住它)。
- **工件正文不再随列表返回**:列表给 `bodyPath` / `bodyBytes` / `commitSha`,
  正文走 `GET /api/artifacts/:id/content?at=<sha>` 现读。三态 **不是 ok 就都不是空正文**:
  `unavailable`(文件不在 HEAD / `at` 不可达)、`drifted`(盘上这份与索引记的不是同一份 ——
  人工改过,下一次提交重建索引收回一致)、提交不可达(`RepoCommitsView.runtime === "unreachable"`,
  与 `unavailable` **处置相反**:前者是「提交被 `reset --hard` 抹掉」,后者是「读不到盘」)。
  ⚠️ **回滚只许 `revert`,不许 `reset --hard`** —— 后者会让 `deliverableCommit` 变成不可达对象。
- **渲染面不变**:`HtmlReport` 仍走 `<iframe sandbox="" srcDoc>`,正文**先 fetch 成文本**再喂进去。
  ⚠️ **不许**改成 `<iframe src="/api/artifacts/:id/content">` —— 那让模型写的 HTML 与应用**同源**,
  `sandbox=""` 是结构性保证、不是过滤器。判据在 `tests/web/deliverable-render.test.ts`
  (**剥注释后**扫全 `web/src`,带正负样本与对真源码的内存变异自检)。
  ⚠️ 用裸 `grep '<iframe[^>]*src='` 复核会得到**假阳性**(它命中注释里的反面教材)——
  本文自己就踩过一次:原始 grep 报 3 处,剥掉注释后是 **0**。**错的是仪器,不是代码。**

### 知识语料:一份**只读**的检索语料,不是记忆(2026-10-08)

**用户裁决**:把「所有角色的对话 / 项目 / 工件 / 中间产出」做成一个**当 RAG 用**的只读语料,
**记忆保持老模式不变**。设计:`docs/DESIGN-KNOWLEDGE.md`。

判据与 `010_memory.sql` 开头那句同源(**会不会淡忘**):

| | memory(不变) | knowledge(新) |
|---|---|---|
| 关于谁 | **用户**(偏好 / 事实) | **项目 / 组织**(对话正文 / 工件正文 / 中间产出) |
| 谁写 | 模型(`memory_remember`,仅业务经理) | **平台**(确定性索引,**零模型调用**)—— 没有写侧能力 |
| 存储 | 库内 TEXT(`memory_fragments`) | **只有索引**:来源坐标 + 偏移 + `sha256` + bigram 列;正文留在原处 |
| 读口 | `memory_search` | `knowledge.read` → `knowledge_search`(目录级)+ `knowledge_read`(正文级) |

- **不复制正文**:工件正文在项目仓、消息在 `session_messages`,块表只存坐标 ——
  与「库只存索引」那条裁决同向,也避免第二份真相漂掉。
- **检索**:`seg` 列存 bigram(`src/shared/text.ts` 的 `indexTerms`,与记忆的 `tokenize` 同一套切法)+
  FTS5 外部内容表。⚠️ **中文直接上 FTS5 是假命中 0**(unicode61 把整段 CJK 当一个 token;
  trigram 对 1–2 字查询也是 0)—— 实测正负样本在设计 §4,回归在 `tests/platform/knowledge.test.ts`。
- **触发全是平台侧的**:回合边界 `housekeepingCommit` 重扫本项目 + 宿主启动 `reindexAllKnowledge`。
  **幂等**(`(source_kind, source_id, seq)` + `sha256`);**读不到不许删已有块**(读故障 ≠ 语料丢失),
  工件数撞 500 单次上限时**跳过按来源对账并如实报出**。
- **分级(tier,030)**:每条块带 `primary`(定稿类工件 / 甲方原话)或 `material`
  (`evidence` / `hypothesis` / `note` / `review_finding` / assistant 叙述 / **未知 kind**);
  检索**排序**改成「tier 优先,同 tier 内保持 bm25 顺序」—— **降权不是过滤**,
  `material` 仍然检索得到。幂等判据从「只有 `sha256`」改成「`sha256` **和** `tier`」,
  否则正文没变的存量行**永远**停在 `NULL`(重扫补上,块 id 不变)。
  ⚠️ **平台判定的是「定稿 vs 原始材料」,不是「内容从哪来」** —— 语料只收工件正文与
  `user`/`assistant` 消息(工具结果根本不进语料),「worker 把抓来的网页粘进产出」在库里
  与「它自己写的段落」长得一样。**任何声称「已识别外部内容」的字段都是假话。**
- **可见性(2026-11-14 已收口一半)**:**工具面按调用者所在项目隔离**(`tools/knowledge.ts`
  的 search/read 都传 `ctx.project`;接待会话在授权层就被拒 —— `knowledge.read` 不进
  `INTAKE_CAPABILITIES`,工具内的 null 守卫是第二道;⚠️ 2026-12-06 批 5:那份名单此后只管其余四个角色 ——
  业务经理在没挂项目的对话里拿得到 `knowledge_*`,不带 `projectId` 时由派发器第 2.5 步拒并指路,不是在授权层
  收窄)。**人的读面保持全局**
  (记忆页是单一甲方的观测面,by design)。**scope 列决定不建**:`project_id` 就是 scope,
  而「global」没有写入口(闭集每值须有真写入口,025 纪律);`tainted` 也没有写入口
  (平台判不了外部内容,§7.1)⇒ 同样不建 —— 已改为 KNOWN_GAPS 新条目。
  **tier 是排序权重,不是可见性边界**(不变)。收口之后 `knowledge.read` **仍然可用**(与 `memory.*` 同理)。
- **读面(2026-10-08 补)**:记忆页第三段「知识语料」= `GET /api/knowledge`(量级 / 时效 /
  机制状态)+ `GET /api/knowledge/chunks?q=&projectId=&limit=`(`q` 有值=检索、没值=按时间浏览)。
  状态判据在 `web/src/lib/knowledgeState.ts` 的 `corpusStatus`(纯函数 + 单测):
  **读不到 > 索引与行不一致 > 空 > 落后 > 正常**;`runtime: "unavailable"` **不是**「0 条语料」。
  同目录的 `.probe/knowledge-peek.mts` 是不开服务时的 CLI 查看器(会写库,先拷数据目录)。

### 「待答」队列:**收口项目的提问不是待答**(2026-10-07 真机事故 · 显示口径 2026-10-12 改)

用户报的现象是「待答没有区分项目,A 项目的待答在 B 项目的对话里也看得见」。查下来
**当时的跨项目显示是有意的**(`ClientQuestionDock` 给别的项目那条带一行暗色项目名),
**但那 3 条之所以能常驻,是因为它们兑现不了** —— 这是缺陷。
⚠️ **前半句已于 2026-10-12 被用户推翻**(见下),推的是**显示口径**,不是收口那三条的处置。

真机现场:项目「美股自动化交易平台方案设计·单报告合并版」**00:27 收口**(`done`),
业务经理在**收口之后 8.5 小时**(09:03 / 09:13)又提了 3 个问题。三件事凑成一个
**兑现不了的承诺**:

| | 事实 | 位置 |
|---|---|---|
| ① 提得到 | `PROJECT_SCOPED_PREFIXES` **不含 `client.`** ⇒ 收口后 `ask_client` 仍可用 | `harness/authorize.ts:129`(**有意**:「豁免的是说话,不是改」) |
| ② 没人处理 | 排空器排的是 `listProjects(db,"active")` ⇒ **终态项目永远不进排空器** | `host/serve.ts:1969`(`drainAll`) |
| ③ ⇒ | 用户点「回答」只会多落一条 `decision`,**没有任何人会被叫醒**,而这一条仍然挂着 | `POST /api/client-questions/:id/answer` |

⇒ 「待答」承诺的是「你答了会有人处理」。**兑现不了的队列不是队列,是看起来很正常的噪音** ——
它与「有人欠你三个回答」在屏幕上长得一模一样。

**处置**(`listAllClientQuestions`,2026-10-07):收口项目(`done`/`abandoned`)的提问**不进队列**,
但**条数必须说出来**(`fromClosedProjects` 与 2026-10-12 补的 `closedProjectQuestions`
**同源**,见上面那段)——「另有 N 件来自已收口,不再等回复」。
⚠️ **事实一条都不删**:工件与 `client_questions` 行原样在库里,**项目页那个读面照常显示**
(真机复核:全局队列 `0 条 / fromClosedProjects 3`,项目页 `pendingQuestions 3`)。
`paused` **不算**收口 —— 排空器还会叫它。

> ⚠️ **「别改回只显示当前项目」这条已被用户推翻**(2026-10-12,原话:「在显示层面也
> 区分一下项目吧,就像是待你验收一样,只有切换到这个项目下才能看到」)。当年那条理由
> (「别处的提问重新变成没人知道」)本身没错,但它是**默认口径**的代价,而用户要的不是
> 默认口径。
>
> **现在的形状:接口仍然全局,筛选在显示层。**
>
> - `GET /api/client-questions` **仍然一次给齐所有项目** —— 筛选是**显示口径**,
>   不是数据面的隐藏;别处要用、要审计的都还拿得到。⚠️ **别把它顺手挪到后端**
>   —— 那会让「本项目有几件待答」这种问题**无接口可问**。
> - 显示层那道筛是纯函数 `web/src/lib/questionScope.ts` 的 `scopeClientQuestions()`
>   → 切到哪个项目才显示哪个项目的;`projectId === null`(接待会话)**返回空**
>   而不是「全部」—— 悄悄退化成全局面板 = 上面「本项目一切正常」下面挂着别的项目的提问,
>   而且是**默默地**回来的。
> - **不藏的补偿是左栏**:`HistoryRail` 的项目节点带 `counts.pendingQuestions`
>   (`HistoryRail.tsx:125`),「待你回答 N 个问题」标在**项目名下** ⇒ 别的项目有 N 件,
>   仍然看得见、也知道去哪儿点。
> - ⚠️ **随之多出来的那个真问题**:收口那批原来报的是**全局**计数,按项目显示之后
>   它会把别的项目的条数报在当前项目名下。后端因此补了 `closedProjectQuestions`
>   (带项目坐标的同一批,**只数不渲染** —— 渲染了就是给一排点了也没人处理的按钮),
>   显示层从那一份里数出**本项目**的条数。
> - 回归:`tests/web/question-scope.test.ts`(12 条,含三处判据自检)+
>   `tests/platform/client-question-closed-project.test.ts`(12 条,含「排空器只跑 active」
>   那条源码 grep,带正负样本自检)。

### 成员页「他说了什么」:按 agent 看**对话全文**(2026-10-26)

**用户原话**:「我想看看每一个agent 进行中、已完成的具体的对话内容,只读就好了,
在成员的这个页面中新增这项功能」。

改之前,成员面板里那块叫「他产生了什么对话」,接的是
`GET /api/projects/:id/member-conversations` 的一组**摘要**:每条**截到 90 字**、
**新的在前**、默认折叠。那是**清单**(谁说过几条),不是**内容**。

现在那一块叫「他说了什么」,长在成员面板里
(`web/src/components/members/AgentConversations.tsx`)。**2026-12-08(企业级打磨 P7)**:正在说的那一轮
单列一块,说完的收在可展开的清单里(「已说完的 · N 条」);已结项的项目整块叫「说过的话」、没有「正在」那一块。

| 两个读面 | 谁用 | 答什么问题 |
|---|---|---|
| `GET /api/projects/:id/member-conversations` | 只剩页面底部「不在成员表里的发言」(`strangers`)+ 页签角标 | **谁**说过话、各说了几条 |
| `GET /api/projects/:id/agents/:agentId/conversations?sessionId=&limit=` | 成员面板 | **这个人具体说了什么**(逐条对话线 + 选中那条线的**全文**) |

⚠️ **`MemberPane` 的 `conversation` / `conversationError` 两个 prop 已删** ——
读者(那块摘要列表)不在了;留着就是死参数。`ConversationCard` 与
`useMemberConversations` **保留**:`strangers` 那一段还在用它们。

**后端两条判据**(都在 `src/platform/transport/http.ts` 的 `agentConversations`):

- **`messages` 只有两类**:① 他自己的发言;② **甲方在同一线上的话**。
  别的角色的话不在(那在它们自己的面板里),**平台通知(`kind='system'`)也不在**
  (那在项目页「组织运行态」)。⚠️ 甲方的话与平台通知在库里都是 `agent_id IS NULL`
  ⇒ **必须靠 `kind` 分开**;只按 `agent_id` 过滤会把平台通知端上来。
- **条数是 SQL `GROUP BY` 的真值**(`countAgentSessionLines`),`messages` 是一**页**
  (默认 200 / 上限 500)。两者混在一起的那一版会在消息一多时**静默少数** ——
  而少数的那一版和正确的那一版在屏幕上长得一模一样(与 `memberConversations` 同一纪律)。
  截断标志用 **`limit + 1` 多取一条**判:`rows.length === limit` 会把「**恰好** limit 条」
  误报成被截断,而「这一页里还含甲方的话」也会让它与线头的 `messageCount` 对不上。

⚠️ **窗口取的是最近 N 条,交回去必须倒回正序**(旧 → 新)。切尾巴要从**末尾**切
(`slice(len - limit)`):仓储层交回来的已经是正序,`slice(0, limit)` 会把窗口变成
「最早 N 条」—— 这条是本次实现的第一个 bug,回归钉住了它(正负样本各一)。

**「进行中」的数据源 = 前端 WS 的**在飞轮**(
`web/src/stores/chat.ts` 的 `inFlight`,按 `projectId + agentId` 过滤)。
**没有**用忙闩(`hub.runningTurns()`):它答的是「**有没有回合在跑**」,不带
`sessionId` 也不带内容 —— 用它只能显示一个「在跑」的灯,给不了「他在说什么」。
⇒ **代价要说清**:WS 断流时那一块会空,界面如实写「进行中的内容只在它正在跑的时候
看得见」,而**已完成的那部分照常显示**(它来自库,与 WS 无关)。

⚠️ **「读不到」与「还没查过」都不许长成「共 0 条」** —— 三态在界面上必须不同:
`读不到` / `正在读取…` / `共 N 条`。这三支由 `AgentConversationBody` 的 `known`
判据承担,**同一个不变式在两处被断言**:行为副作用在
`tests/web/members-conversations.test.ts`,源码级接线在
`tests/web/c10-dead-code.test.ts`(那条「错误要传下去」的断言 2026-10-26 换了落点,
判据一个字没改)。

⚠️ **落库的只有回合的最终正文**:工具调用与思考**不进 `session_messages`**
(库里只有 `user` / `assistant` / `system` 三种 kind)。所以「已完成」看到的是
**那个回合说了什么**,不是全过程流水;「进行中」才看得到思考块与工具名。
界面上这两件事分开显示(`liveTurnParts`),与 7-I「`thinking` 与 `text` 是两条流」同源。

回归:`tests/platform/agent-conversations.test.ts`(12 条)·
`tests/web/members-conversations.test.ts`(14 条)·
`tests/web/members-activity.test.ts`(适配新 prop,40 条) ·
变异自检 10 条全部实测变红(`.probe/mutation-agent-conversations.py`,每条都断言
「改后那一行确实变了」)。

### 交付物**类型**(2026-10-07 / 2026-10-08,migration 025 / 026)

用户原话(2026-10-07):「定义一下交付物都有哪些类型,先实现一个最简单的,html 的报告(技术方案、
架构图、汇报材料等等,但凡是只有信息交付的,都可以用 html 产出),同时预留其他类型的交付物,
比如说 git 仓库以及 git 仓库上的一些提交」。

用户原话(2026-10-08):「加一个新的交付物类型,叫做**代码服务**,这个是一个 git 仓库,然后这个
仓库可以**独立部署到 docker 上面**」。

**闭集 `DeliverableType` = `["html_report", "code_service"]`**,在
`src/platform/storage/repo/artifacts.ts`(与 `ARTIFACT_STATUSES` / `ARTIFACT_LINK_RELS`
同一个位置);契约侧同名联合在 `shared/types/platform.ts`。`board_write` 的
`deliverableType` 参数不变。

⚠️ **四条纪律,四个不同的方向**:

- **加一种类型的判据是「有没有真的写入口」,不是「该不该有名字」。** `git_repo`、仓库上的
  某几个提交、镜像、部署实例**都还不在闭集里**;`code_service` 在,因为它的写入口**带现场核对**
  (见下)。7-E 的病是「代码里声明了一个平台造不出来的东西」—— 提前写进闭集,模型就会照着
  这个声明去 `board_write`,然后拿到一条「还没实现」的错误。**闭集里每个值都必须有真的写入口。**
  预留靠的是**结构**:`artifacts.deliverable_type` 是一列(`kind='deliverable'` 的 1:N 属性),
  类型专属坐标落 `metadata_json`,按类型分派读法。
- **`kind='deliverable'` 必须给类型,非交付物不许给类型。** 缺了就拒收并回灌闭集;
  多给了也拒收 —— 静默丢掉参数 = 替模型把它没做的事抹平了(7-D)。
- **交付物上的 `deliverable_type IS NULL` 是合法状态**(真机 23 条,全是 016 之后的 markdown)。
  读面**必须先看 `kind` 再看类型**(`web/src/lib/deliverable.ts` 的 `bodyMode`,有单测):
  把那 23 条当 `html_report` 渲染 = 23 片空白,而空白看起来像「平台坏了」。
  新写入被强制带类型,所以 NULL 只会减少;**不许为了「整齐」去改写历史行**。
- **两个类型的正文语义不同**:`html_report` 的正文**就是交付物**(一份 HTML 文档),
  `code_service` 的正文只是一份 markdown 说明,**主体是 `metadata_json` 里的仓库坐标**。
- ⚠️ **`artifacts.status='accepted'` 读作「定稿」,不读作「甲方验收了」**(2026-10-08,029)。
  它由**作者**写(`board_write` 的 `status`)= 「我整合完了、可以交出去了」;
  甲方收不收是**另一张表**(`delivery_verdicts`,只有 HTTP 面能写)。见下「甲方验收」一节。

#### `code_service` 的写入口 = 平台**当场去盘上核对**

⚠️ **2026-10-08 起代码服务复用项目仓**(不再有独立仓库),交付物的**边界**因此改由
`servicePath`(仓内相对路径,如 `services/billing-api`,Dockerfile 在它里面)表达。
`metadata` 必带**六项**:`repoPath`(**= 项目根**)/ `servicePath` / `branch` /
`headCommit` / `service` / `port`。
写入那一刻 `tools/blackboard.ts` 的 `verifyCodeService` 调 `codeservice` 端口
(`src/platform/codeservice/git.ts`)去读一遍,**七件事一件不过就拒收**(每条拒绝都带可执行的处置):

① 路径存在且**在工作根之内**(realpath 之后比,符号链接也拦得住);② 它**就是仓库根**
(`git rev-parse --show-toplevel` 必须等于它,不是子目录);③ 真的是 git 工作区;
④ 有提交(HEAD 解析得出来);⑤ `headCommit` 与真实 HEAD 一致、`branch` 的顶端就是它;
⑥ **`servicePath` 在仓库内、存在、是目录,且里面有 `Dockerfile`**;
⑦ **服务目录里至少有一条被提交的文件** —— 否则 `git log -1 -- <servicePath>` 给不出 sha,
而**回退到 HEAD 就是把「交付物根本没进版本库」说成「这版就是 HEAD」**(自信的假话)。
⇒ 编码工提示词因此把顺序写死:**先 `git add services/<名> && git commit`,再 `board_write`**。

核对通过之后,写进库的坐标是**平台读到的值**,并**原样回灌给模型**:
`headCommit`/`headSubject`(交付那一刻的仓库现场)、
**`deliverableCommit`/`deliverableSubject`**(= `git log -1 -- <servicePath>`,
**这个交付物的版本**)、`commitCount`/`files`(**按 `servicePath` 算**)、
`ignoredFiles`(被 `.gitignore` 吃掉、**甲方 clone 不到**的那些)。
⚠️ **`deliverableCommit` 与 `headCommit` 不是一回事**:平台每回合都写工件并提交,
HEAD 一直在动,而交付物可能根本没变 —— 读面说「这版交付物是什么」必须用前者。

⚠️ **没接上核对面时拒绝,不放行** —— 缺省放行等于「在这台机器上写一条假交付物是合法的」。
⚠️ `GIT_DIR` 这类环境变量必须 **`delete` 而不是设成 `""`**:空串会被 git 当成一个路径
(`fatal: not a git repository: ''`),于是每次核对都失败,而错误读起来像「这不是 git 仓库」。

**读面两条边**(`ArtifactView.codeService` 由服务端 `views.ts` 从 `metadata_json` 解析;
`GET /api/artifacts/:id/commits` 是**现读**的最近提交):
⚠️ 交付时记的 HEAD 是**那一刻**的事实,而「这个仓库后来改了什么」只能现在读 ——
存进库就会过期,而过期的快照看起来与新鲜的一模一样。
`runtime: "unavailable"` 是**读不到**,不是「没有提交」(同 `ProjectLiveView` 那条纪律)。

**渲染面 = `<iframe sandbox="" srcDoc>`**(`web/src/components/deliverable/HtmlReport.tsx`),
不是 `dangerouslySetInnerHTML`:内容是模型写的 HTML,而模型会照抄它读过的东西(worker 抓来的
网页片段),「自己人写的」不能当安全依据。空值 sandbox = 脚本/表单/`allow-same-origin` 全关 +
不透明来源 ⇒ **结构性保证,不是过滤器**(与 `lib/markdown.ts` 选 micromark 而非 marked 同源)。
**「新窗口打开」是下载 `.html`,不是 `window.open`** —— blob URL 继承本应用来源。
写入层因此**拒绝**带 `<script>`/`<iframe>`/`<object>`/`<embed>` 的正文(≤512 KiB),
好让模型当场拿到可执行的处置,而不是甲方收到一页空白。

**第二种类型 `code_service` 的渲染面完全不同**(`web/src/components/deliverable/CodeService.tsx`):
它的**主体是仓库坐标**(在 `metadata_json` 里),正文只是一份 markdown 说明。
所以 `bodyMode` 有三个分支,把它当 `html_report` 渲染 = 一片空白、当 `text` 渲染 = 坐标根本看不到。

## 甲方验收与「待收货」(2026-10-08 · migration 029)

> **用户裁决(原话)**:
> 「把甲方从『只读观察者』变成闭环里的一等主体:交付 → 甲方验收 → 收口 / 返工 / 下一版」
> 「**只有甲方认可了之后,项目才算是结项**,业务经理把交付物给到甲方之后,项目进入『待收货』状态」

### 它修的是一道**假门**

在此之前,交付与收口两道门的资格判据都是「存在 `status='accepted'` 的 `deliverable`」——
而那个 `accepted` 是**申请人自己写的**:PM 提示词逐字教它「`status` 用 `accepted`,
因为交付那一环的资格判据是『已验收的交付物』」;真机库 7 份交付物**全部** `accepted`,
作者是 `wk` / `pm` 自己 ⇒ **门的判据 = 申请人的自我声明**,而收口**不可逆**。
(对照 `code_service` 的写入口 —— 平台**当场去盘上核对七件事**,那才是真门。)

### 两个词,两件事(这条分不清就会再造一次假门)

| 词 | 谁写 | 意思 |
|---|---|---|
| `artifacts.status='accepted'` | **作者**(`board_write`) | **定稿**:我整合完了,可以交出去了 |
| `delivery_verdicts.verdict` | **只有甲方** | **收不收**:`accept` / `reject` |

- **`delivery_verdicts`**(029)**纯加法、不重建任何表**:`seq` 自增主键 + `project_id`
  (CASCADE)+ `artifact_id`(**NO ACTION**:删交付物不抹掉「甲方判过它」这件事)+
  `verdict CHECK IN ('accept','reject')` + `note` + 两条索引。**append-only**:
  改判(拒收 → 返工 → 再交付 → 接受)是新写一行,读面取 `(created_at, seq)` 最新那条
  —— 与 021 的 `review_verdicts` 同一条理由。
- **唯一写入口是 HTTP**:`POST /api/artifacts/:id/verdict`。它**不是工具、不在任何角色的
  ceiling 里** —— 做成工具就意味着某个模型能替甲方拍板。四条拒收都带可执行的处置:
  不是交付物 400 / 项目已收口 409 / **还没交付给你** 409 / 理由 >2000 字 400。

### 「待收货」是**派生状态**,不是 `projects.status` 的新取值

加一个取值要**重建 `projects`**,而它实测有 **14 张 `ON DELETE CASCADE` 子表**
(`PRAGMA foreign_key_list` 逐表查出来的:project_assignments / works / blockers /
change_requests / asks / meetings / project_sessions / dispatch_attempts / dispatch_events /
turn_usage / client_questions / review_verdicts / artifacts / knowledge_chunks)——
026 的探针已经证明过「数据少的时候那种重建**不报错而静默清空子表**」。
为一个完全可以从别的表算出来的状态去动 14 张表的级联,是**把一个查询换成一次数据风险**。

⇒ 判据只有一条,落在 `delivery_verdicts` 上:

```
待收货 ⟺ 存在「已交付(project_sessions.deliverable_artifact_id 非空)且没有裁决」的交付物
```

**三个消费者读同一个函数** `deliveryAcceptance()`(`repo/deliveryVerdicts.ts`):

- 读面 `transport/views.ts` 的 `lifecycleOf` ⇒ `ProjectSummary.status` 显示 `awaiting_acceptance`
  (契约里的 `ProjectLifecycleStatus`,**只精化 `active`**;`paused`/`done`/`abandoned` 不显示);
- 规则 `collectRuleFacts` 的 `acceptancePending`(收口门的一格);
- 工具门 `tools/project.ts` 的 `project_close`(模型直接调也绕不过去)。

⚠️ **收口门因此从 8 条变 11 条**:`acceptancePending` 非空(甲方没表态)或
`rejectedDeliveries` 非空(甲方要改)⇒ 都不叫收口。`abandoned` **不受挡**
(放弃不需要甲方先验收)。

### 拒收之后有人接手:`rework_rejected_delivery`

与 `rework_failed_review` **同构**(一行结构化结论 → 下一步),**共用** `reworkOwner`
(「有作者就给作者,没有退 PM,第 3 轮换人」):

| | 质检返工 | 甲方拒收 |
|---|---|---|
| 结论 | `review_verdicts.verdict='fail'` | `delivery_verdicts.verdict='reject'` |
| 目的地 | 产出的作者 ⇒ PM 兜底 ⇒ 第 3 轮换人 | **同一个判据** |
| 终止 | 那条工作项上出现了比结论更新的产出 | **那之后又交了一份定稿**(`deliverable` + `accepted`) |

⚠️ 终止判据**比质检那条更窄,而且这是回归里现出来的**:作者写一条 `note`(「我明天改」)
就把它算成返工完成的话,待办消失、被拒那版还在、收口门不成立、**没有任何人再被叫醒**
—— 静默停的同款。写一份 `open` 草稿同样不算(交付要的是定稿),那种死尾由
`review_undelivered_project` 兜底。

⚠️ **甲方那句话(`note`)照原样进任务正文** —— 与 `rework` 的「正文一个字都不搬」相反:
那边是几千字审查意见(复述白占 context),这边通常一句话,而且它是**唯一的现场**
(裁决不是工件,模型 `board_read` 读不到)。没写理由时**不替他编**,如实说「他没写」,
并指出唯一能问的人(业务经理)。

⚠️ **被拒的那一版必须退休**:`board_write` 交新定稿时把被拒的那一版标 `superseded`
(与质检返工同一处逻辑)。少了它,收口门会读到一个**永远消不掉的拒收** ⇒ 项目永远收不了口。

⚠️ **收口项目上不给按钮**:`ArtifactAcceptanceView.projectClosed` —— 后端一律 409
(收口不可逆),所以读面说「已交付 · 未被验收(项目已收口)」而**不是**给一排兑现不了的按钮;
`counts.pendingAcceptance` 与**对话页右栏那张「待你验收」面板**(`AcceptanceDock.tsx`)**同口径**(终态项目恒 0,
免得出现「徽标 7、清单空」)。**事实一条不删**:那份交付物的卡片照旧如实说它没被验收过
—— 真机那个项目 2026-10-07 就 `done` 了,而验收是 10-08 才有的,那 7 份交付物全是这个形状。

**回归**:`tests/platform/delivery-acceptance.test.ts`(33 条)· `tests/web/delivery-verdict.test.ts`
(14 条)· `project-close-rule` 的逐格拆解里加了「已交付但甲方没验收」「甲方拒收」两格 ·
`dispatcher-c3` 的期望值改判(交付之后**不再**立刻 `close_project`,并补了「甲方接受之后
那条待办真的会来」的正向续演)。

## MCP:定义归人,授权可 agent(2026-10-16 · Wave 1)

**两个动作被刻意分成两层**,合成一层就出事:

| 层 | 动作 | 谁有权 | 落点 |
|---|---|---|---|
| **定义** | 新增一个 server(command / url / env) | **只有人** | `POST /api/mcp/servers` |
| **授权** | 把**已存在**的 server 开给某角色 | **人 + agent 都能** | `PUT /api/mcp/roles/:role` 或 `mcp_grant` |
| **运行时** | 建会话时冻结一份快照 | 平台 | `RuntimeDeps.mcpFor` |

⚠️ **没有任何一个工具能新增 server 定义**。理由与 029 同源:`POST /api/artifacts/:id/verdict`
「不是工具、不在任何角色的 ceiling 里 —— 做成工具就意味着某个模型能替甲方拍板」。
MCP server 定义 = 在这台机器上执行任意命令 / 向任意地址出网,同款处置。
工具只有三个:`mcp_list`(读)/ `mcp_grant` / `mcp_revoke`。

> ⚠️ **2026-11-28(040)修订:上面两条各多了一个例外,而且是用户点的头。**
> 用户裁决「自己的 rag 和代码仓库不需要我放行」。角色**自己仓库**里
> (`<工作根>/roles/<角色>/tools/<名字>/mcp.json`)的 MCP 服务**不经授权文件**、直接进**他自己的**会话
> (`mcp/solve.ts` 的 `solveOwnMcp`:只能是本地进程、`env` 里不许引用凭据、被甲方停用的不连、
> 撞了人的目录人的一份赢)。三个执行角色与质检**仍然没有** `mcp.read` / `mcp.grant`,人的目录一个字节动不了。
> 下面「两个执行角色与质检**零 MCP**」那句从此读作「零**授权**」。
> 全文见「自己的仓库与经验库」一节。

### 落点是文件,不是表

```
<dataDir>/harness/mcp/servers.json      ← 目录(HTTP 写)
<dataDir>/harness/mcp/secrets.json      ← secret(Keyring 加密,0600)
<dataDir>/harness/mcp/{role}.json       ← 该角色授权,形状同 ToolSetFile:{allow,deny}
```

**不建数据库表**。模块 = `src/platform/mcp/{config,secrets,grants,solve,piConfig}.ts`。
HTTP 面:`GET|POST /api/mcp/servers` · `PUT /api/mcp/servers/:name/secrets` ·
`DELETE /api/mcp/servers/:name`(仍被授权 ⇒ **409 并列出那些角色**,不静默级联)·
`GET|PUT /api/mcp/roles/:role` · `GET /api/mcp/roles/:role/backups` ·
`GET /api/mcp/dir`(配置目录 + `strayFiles` 落在空处的意图)。

- **secret 明文不进 DB、不进任何 API 响应、不进日志、不回写文件**;解不开的只报**键名**。
- `env`/`headers` 里**硬拒 `!` 开头的值**(pi 的 `!command` 是任意命令执行后门),只允许 `${VAR}`。
- **角色分配**:`mcp.read` 给 business_manager 与 project_manager;`mcp.grant` **只给 project_manager**;
  两个执行角色与质检**零 MCP 授权**(他们已有 `code.exec`,再叠外部工具是纯扩权;
  2026-11-28 起唯一的例外是角色**自己仓库**里的 MCP 服务 —— 不经授权文件、只进他自己的会话,
  见「自己的仓库与经验库」一节)。
- **收口项目停用 MCP**:`authorize.ts` 的 `PROJECT_SCOPED_PREFIXES` 加了 `"mcp."`,
  且**没有**加进 `DIALOGUE_SURVIVES_CLOSURE`(豁免的是「说话」,不是「用外部工具」)。
- ⚠️ **授权只影响新建的会话** —— 会话池键是 `(项目, 会话, agent)`。改完授权要对已存在的会话
  重建才生效。`mcp.grant` 因此**不在** `NUDGE_CAPABILITIES` 里(叫醒 agent 对旧会话无效,只是噪音)。

### 坏授权文件的退路方向与 L2 集合文件**相反**(故意的)

`harness/toolSet.ts` 的坏文件退化成「ceiling 全集」= **放宽**;而 MCP 授权文件是**增量机制**,
坏文件必须退化成 **零授权**。授权文件的坏掉若按「全放行」处置,一次笔误就是一次**静默提权**。
两个文件头的注释都写了这条,`tests/platform/mcp-grants.test.ts` 钉住对照。

### ⚠️ pi 1.2.0 的四个坑(每一处都有断言钉住,`tests/platform/mcp-wiring.test.ts`)

1. **SDK 会话不加载内置扩展** —— `session.ts:249` 自己传
   `extensionFactories: [createToolSearchExtension(), createMcpExtension({...})]`。
2. **`bindExtensions` 不会被 `createAgentSession` 自动调用**(`dist/core/agent-session.js:2630`
   有该方法,`dist/core/sdk.js` **零调用**)⇒ 不显式 `await` 它,server 永不连接且**表面零报错**。
   建出来的 session 没有该方法 / 绑定失败,都写进 `wiring.mcpBindError`,**不静默**。
3. **fail-open** —— `agent-session.js:193-197` 的 `_allowlistFiltersMcp` 只在「allowlist 空」
   或「有条目以 `mcp__` 开头」时为 true,`:1123 _isAllowedTool` 在 false 时**保留全部 MCP 工具注册**。
   ⇒ 有授权时 `mcp__<server>__*` **必须**进 `unifiedAllowlist`(`sdkAdapter.ts:228`),
   而它不在闭合 `ToolName` 集里 ⇒ `classifyToolset` 单独给了 `mcpPatterns` 这个桶,
   既不进 `TOOL_INDEX` 查找、也不算 `unplaceable`。
4. **资源工具越界** —— `list_mcp_resources` 等到达「每个 enabled 非 hidden 的 server」。
   ⇒ 未授权的 server 必须**显式** `{enabled:false, exposure:"hidden"}`,**不能只是不列**。

另两条:`autoEnableCodemode: false` 写死(codemode 的调用**不经过** active tool set,
allowlist 拦不住它);**刻意不给 `projectConfig`**(pi 默认还会读 `<cwd>/.pi/mcp.json`,
而 cwd = 项目仓根 ⇒ 会进 git、对甲方可见)。

### Wave 1 的缺口(如实记,别当已接线)

- **没有 WebUI** —— 配置走 HTTP 接口或 agent 工具;UI 是它未来的一个消费者。
- **不支持 OAuth 登录** —— `openUrl` 只 `log.warn` 记下 URL(三生没有 TUI,跑不了浏览器回调)。
- **连接状态读不到** —— pi 把它写进 `<agentDir>/mcp.log`,平台读不着。
  `PiConfigResult.connectionState` 的类型是**字面量 `"unavailable"`**:宁可没有这个字段,
  也不伪造一个「已连接」(与 `ProjectLiveView.runtime = "unavailable"` 同一条纪律)。
- **MCP 调用暂不接进 `turn_usage` 成本观测**。

## 成本:只做观测,不设上界(2026-10-08)

> **用户裁决**:「针对『成本没有上界』现在这个阶段可以放松一点,**先只做 observation**」。

所以**没有加任何闸门**(不拦、不警告、不自动停)。做的是把观测面补完:

- **`byWork`**:按**工作项**分桶(此前只有 `byAgent` / `byDay`)。`byAgent` 回答「谁在花钱」,
  `byWork` 回答「**哪件活在花钱**」—— 后者才是能做决定的那一问。真机事故(2026-10-06)
  是一条工作项**单回合读进 109,231 token** 撞墙钟被 `abort()`;
  在只有 `byAgent` 的读面上,它和别的活长得一模一样。
  `work_id IS NULL` 那一桶是**平台回合**(播报 / 答复处置 / 收口判断):真实花费,
  **既不许并进某条工作项(假归属),也不许丢**(丢了之后分项和与合计对不上)。
  **不截断**(工作项是十位数量级,截一条就可能截掉最贵的那条)。
- **前端第一次有读者**:`useProjectUsage` 此前**一个渲染点都没有**(hook 与端点都在,
  没有任何页面用它 —— 「代码里写了逻辑」≠「它有读者」的第 N 次复发)。项目页新增「成本」段:
  全历史 / 窗口 / 今日 + 谁花的 + **花在哪件活上**;窗口与「最近一笔」都写在明面上
  (一个没有窗口的合计数字看起来永远是对的)。
- 反造假:`usage === null` 且未查完 ⇒ 「加载中」(不是 0);读失败 ⇒ 印 error;
  窗口内没有账 ⇒ 「一笔都没有」(不拿「现在」冒充)。

**真机第一次读出来的事实**:平台回合 **20 个回合吃掉 1,026,083 token**,
而每条研究工作项 3–7 万 —— **81% 的钱花在播报 / 交付 / 收口判断 / 答复处置上**,
不是花在写方案上。这正是「先做 observation」的价值:**不知道钱花在哪,设上界只能靠猜。**

**仍然没有的**(如实):预算闸门、按工作项的 token 上界、超支告警。

## 提示词(harness)

- 单元内容在 `harness/system_prompts/`,**17 个唯一单元**(2026-11-15 +`methodology.core`:三个干活角色共享的方法论;2026-11-27 +`business_manager.duty`;2026-11-28 +`own_kit.core`:三个干活角色共享的经验库与自己的仓库);构建时由 `scripts/copy-harness.mjs` 拷进 `dist/harness/`(出厂副本)。
- 运行时从**数据目录**读:`<dataDir>/harness/system_prompts/{unitId}.md`(`src/platform/runtime/promptAssembly.ts`)。
- 角色→单元的声明在 `ROLE_SPECS[].promptUnits`:5 个角色共 **26 处声明**、17 个唯一单元。跨角色共享的有**五个** —— `collaboration.ask`(4 个角色)、`collaboration.convene`(2 个角色)、`change.propose`(2 个角色)、`methodology.core`(3 个干活角色,2026-11-15 起)、`own_kit.core`(3 个干活角色,2026-11-28 起)。
- **角色中文名的第三处写法已彻底删掉**(2026-10-08):`runtime/promptAssembly.ts` 曾有一张
  `ROLE_NAME`,先写着 `Worker(执行者)`、后写着「质检审查员」(而 `ORG` 是「质检」)——
  现在**没有那张表了**,系统提示里的「# 你的角色:X」直接调 `roleDisplayName()`。
  `tests/web/role-names.test.ts` 的第三条断言同时从 `toContain` 改成**逐字相等**
  (旧写法 `"质检审查员"` **包含** `"质检"`,于是那条断言曾是**假通过**)。
- 系统提示 = 机械生成的角色简报(从 `ROLE_SPECS` 转写)+ 盘上真正装载到的单元。**盘上没有的单元如实报为 missing,不静默吞掉。**
- **工具清单文件**在 `<dataDir>/harness/tools/{role}.json`(L2;文件名必须正好是角色编号,写错了不会被读取,角色配置页与成员页那张卡会把落空的文件名列出来)。读取 = `src/platform/harness/toolSet.ts`,对用户可见 = `GET /api/harness` 每个角色的 `toolSet`;**2026-11-15 起有写面**(`PUT /api/harness/tools/:role`、`POST /api/harness/tools/:role/reset`,前端在 `#/harness` 角色配置页勾选/恢复出厂;也可以直接改文件,改完不用重启,每个新会话现读一次)。

> ⚠️ **两个方向都不会自动同步(2026-10-05 实测,第二个方向此前没记)。**
>
> - **新数据目录**:用 `--data <临时目录>` 首跑时,`platform smoke` 会打印「声明了但盘上没有」,模型只拿到角色简报。要用新目录就先把出厂单元放进 `<dataDir>/harness/system_prompts/`。
> - **已存在的数据目录:改了仓库提示词、不做一次 reset,运行期一个字节都收不到** —— boot 既不播撒也不覆盖。实测 `~/.sansheng/` 有 4 个单元停在 W2 之前(`business_manager.core.md` 只有 39 行,出厂 215 行)—— **「仓库里写了」≠「模型收到了」**(7-B 的同款复发,只是这次断在部署那一步)。
>
> 写回走 `src/platform/harness/write.ts` 的写面(前端入口在角色配置页 `#/harness` 与成员页每个成员面板里的
  「角色配置」折叠卡,`RoleHarnessSection`;工作台由页面持有,保存成功后把
  `useHarnessRoles({ revision })` 推一格 —— 否则成员卡角标会拿着旧数继续显示「配置 N 处」):`POST /api/harness/units/:unitId/reset` → `resetPromptUnit`(校验 id → **备份** → 原子写 → 回读),备份落在 `<dataDir>/harness/backups/prompts/*.bak`。全量写回一次:`npx tsx .probe/w3-reset-prompts.mts <dataDir>`。
>
> ⚠️ **reset 之后要重启进程才对已存在的会话生效** —— 系统提示在**建会话那一刻**读盘一次,而会话池(`(上下文, agent)`)在进程活着时一直复用。实测:同一个进程里 reset 后再触发,系统提示仍是 **5722 字符**;重启后同一次触发是 **14340 字符**。上面「工具集合文件改完不用重启」同样只对**新会话**成立。

## CLI 与真机验证

CLI 只有 4 个命令(`--help` 自己看);**无参数 = 起平台服务**:

```
platform smoke      真 provider 建真会话,校验「声明 vs SDK 实际激活」,并列出缺失的提示词单元
platform-run        真跑一个工作项(**写真实数据目录**)
platform-serve      常驻宿主:HTTP + WS + 托管前端 + 排空定时器(默认 127.0.0.1:2718)
help
```

真机入口:`node dist/src/cli/index.js platform-serve --data <临时目录> --port <端口>`(provider 配置需把 `~/.sansheng/` 里的 settings 与 keyring 拷进临时目录),然后 `curl /api/health` 应返回 `{"ok":true,...}`。

> `package.json` 的三个入口(批次 19 修好,之前三个都指向不存在的文件/未知命令):`dev` = `dev:server`(`tsx watch src/cli/index.ts platform-serve`)+ `dev:web`(vite 5173);`start` = `node dist/src/cli/index.js platform-serve`。vite 的 `/api` 与 `/ws` 代理目标是 **2718**(`vite.config.ts`)。⚠️ 它**必须**与 `platform-serve` 的默认端口一致 —— 写错了 proxy 就指向一个没人听的端口,而界面只会「连不上」;这两处曾经各写一个(2718 / 2719),2026-10-08 统一回 2718。

## pi 依赖:三生**不依赖**本机装没装 pi(2026-10-15 实测)

`package.json` 里 `@earendil-works/pi-coding-agent` 是**普通 npm 依赖**(2026-10-15 从 0.87.1 升到 **1.2.0**,与本机 pi CLI 对齐),装进三生自己的 `node_modules`。全部 30 个 pi 包来自公共 registry(npmmirror / npmjs),`src/` 里唯一的 `execFileSync` 调的是 `git`,**零处引用 `.pi`**。

实测:空 `HOME`(无 `.pi`)+ 临时数据目录起 `platform-serve` ⇒ `/api/health` 正常、自建 `sansheng-workspace` 与 `harness/system_prompts`、**HOME 里始终没出现 `.pi`**、启动日志零 warn。⇒ 目标机器只要 **Node ≥ 22.19**(pi 的 engines,比本仓写的 `>=22` 高)+ 能访问 registry。

### 配置从哪来 —— 三生自己的数据目录,不是 pi 的

| 配置 | 读自 |
|---|---|
| provider / modelId / baseUrl | `<dataDir>/settings.json` |
| API key | `<dataDir>/.keyring`(`boot.ts:98`;masterKey 是**明文 base64**) |
| **凭据 → pi 的通道** | **运行期内存**(2026-11-28):`getOrCreateSession` 把 active provider 的明文 key 交给 `createPlatformSession`(`serve.ts:2254`),后者在它自建的 `ModelRuntime` 上 `setRuntimeApiKey`(`providers.ts` 的 `platformModelRuntime` / `armRuntimeApiKey`)再把这份 runtime 交给 SDK;`process.env` **一个字节都不写**(`tests/platform/provider-key-channel.test.ts` 有哨兵)。没给 key 的路径(注入假会话的测试)才走 SDK 自己的来源:`agentDir/auth.json` 或用户 shell 里的 env |
| model 元数据 | pi-ai **内置 catalog**(见下) |
| 提示词单元 | `<dataDir>/harness/system_prompts/{unitId}.md` |
| 工具集合(L2) | `<dataDir>/harness/tools/{role}.json` |
| agentDir | `<dataDir>/agent`(`serve.ts:1324`,可被 settings 覆盖) |

⚠️ **`<dataDir>/agent/models.json` 与 `auth.json` 三生从不写** —— 那一格是空的。

### ⚠️ 唯一的真耦合:SDK 兜底指向 `~/.pi/agent`

pi `core/sdk.js:71-75`:`agentDir` 的兜底是 `getDefaultAgentDir()` = **`~/.pi/agent`**;`authPath` / `modelsPath` **只在传了 `agentDir` 时**才指向它。三生 `serve.ts:1324` 总是传 ⇒ 隔离。但**这是「调用点自觉」撑着的,不是结构性保证**:哪条路径建会话时漏传 `agentDir`,就会**静默读到 pi 的 `models.json` 与 `auth.json`**,不报错。

### 加一个内置 catalog 里没有的 model

⚠️ **本节 2026-12-04 重写**:此前这里描述的 `scripts/model-catalog-overrides.json` +
`scripts/patch-model-catalog.mjs` + `postinstall` **三个文件都已不存在**(2026-11-16 把
catalog 整表 vendor 进平台时删的),`package.json` 也没有 `postinstall` 了。**别再去
`node_modules` 里打补丁** —— 现在平台读的是自己的目录。

**现状:平台自有目录 + 覆盖层**(`src/platform/runtime/agentRuntime/pi/modelCatalog.ts`)

- `CATALOG_JSON` 整表 vendor 自 pi-ai `dist/providers/data/*.json`(42 家 / 1555 条 chat
  模型,生成日 2026-11-16,pi-ai **1.2.0**);运行期形状 `{ provider: { 裸 modelId: Model } }`。
- 三个读函数:`catalogProviderInfos()` / `resolveCatalogModel(provider, modelId)` /
  `catalogChatModels(provider)`;`providers.ts` 的 `resolveModel` 与 `listProviders`
  (`GET /api/providers`,设置页的模型下拉)都读它 —— **一处数据,两个消费者同时生效**。
- **上游没有的模型 ⇒ 写 `CATALOG_OVERRIDES`**(已导出):同名覆盖内置值、新名即新增、
  未知 provider 建新桶;键是**运行期裸 id**(不带 `chat:` 前缀 —— 写错 = **静默不生效**)。
  写**完整**的 Model 对象(siblings 即模板)。
- **每加一条覆盖都要同时改 `tests/platform/model-catalog.test.ts` 的「声明的覆盖清单」**
  —— 那个测试把「平台目录 = 上游 ∪ 声明的覆盖」钉成断言,清单逐项写死。
  变异自检:`.probe/mutation-model-catalog-overrides.py`(**5 条**;该文件基线本就有 3 条
  版本漂移红,所以「跑出来有红」不算数,脚本要求**指定名字的新测试**变红)。

⚠️ **先查上游,再决定要不要写覆盖(2026-11-10 教训)**:原先注入的
`minimax-cn/MiniMax-M3.1-Flash-Preview` 已删,因为**上游 pi-ai 1.4.0 起内置了
`chat:MiniMax-M3.1-Flash`**(1.3.0 还没有)⇒ 自定义那份成了重复数据,而且 preview id 与
上游 id 不同 ⇒ **两个 model 会同时出现在设置列表里**(用户裁决:删掉 preview 那份)。
⇒ 判据:**上游 `node_modules/@earendil-works/pi-ai/dist/providers/data/<provider>.json`
里有没有那个 `chat:` key** —— 有 ⇒ 不要写进覆盖层(并把依赖版本钉到含它的那个版本);没有 ⇒ 才写。
⚠️ 依赖版本下限因此是 **`@earendil-works/pi-ai: ^1.4.0`**(pi-coding-agent 仍固定 `1.2.0`,
它对 pi-ai 的依赖是 `^1.2.0` ⇒ npm 装的是**单份** pi-ai 1.4.0,`npm ls` 已核对)。

**2026-12-04 加的两条**:`zai/glm-5.4` 与 `zai-coding-cn/glm-5.4` —— 上游 pi-ai **1.8.0**
已有、本仓装的 1.4.0 没有。字段**逐字照 1.8.0**(不是照 1.2.0 的 glm-5.3 抄:1.8.0 里
`glm-5.4` 声明了 `input: ["text","image"]` 与 `inputLimits`,而 1.2.0 的 `glm-5.3` 只有 `["text"]`)。
**没有为此升级 pi-ai、也没有重生成整表** —— 那会换掉 model id(如
`MiniMax-M3.1-Flash-Preview` → `MiniMax-M3.1-Flash`)、动到 pi-coding-agent 的依赖面,
收益与代价不成比例;缺一个模型就写一条覆盖。

> ⚠️ 仍然成立的那条:**正确形态是「让 `resolveModel` 读 `<dataDir>` 下的用户覆盖层」** ——
> 那才是「任意用户都能加 model」的结构性功能(需开批次 + 回归测试)。当前覆盖层是**代码内常量**,
> 只服务本仓。

## 更新与部署:改了 pi 依赖之后,**`npm run build` 不够**

```
git pull
npm install        # ← 必需:pi 包版本落在 node_modules 里
npm run build
```

`npm run build` 只编译(`tsc` + `vite build` + `copy-harness.mjs`),**不碰 `node_modules`** ——
pi 包版本升级只能靠 `npm install` 落地。

⚠️ **2026-12-04 更正:这一节原先还写着「catalog 注入靠 `postinstall`」并给了一条
`node scripts/patch-model-catalog.mjs` 命令 —— 那两个东西都不存在了**(见上一节:
catalog 是平台自有的,覆盖层是代码内常量,`package.json` 没有 `postinstall`)。
现在改覆盖层 ⇒ 改源码 ⇒ `npm run build` 就够,`npm install` 不会改 `node_modules`。

## 验证链(改完必须全过)

```
npx tsc -p tsconfig.server.json --noEmit
npx tsc -p tsconfig.web.json --noEmit
npm test                  # 基线见本文开头「基线」一条(别在这里写会漂的数)
npm run build             # ⚠️ 活实例经 npm link 托管的就是仓库的 dist/ —— 它还在跑就到 /tmp 的副本里 build
node dist/src/cli/index.js --help   # 产物能不能起(tsc 绿 + build 成功都不代表,见文末「收尾批」)
npm run check:design      # 设计一致性 E1–E14
```

`check:design`(`docs/check-design-consistency.mjs`)校验两份设计文档之间的引用闭合:能力↔工具展开表、能力↔角色矩阵、writeKinds 合法性、文档声称的计数、跨文档 §引用。**改 `ROLE_SPECS`、`CAPABILITY_TOOLS` 或设计文档后它最可能红。**

## 编码纪律

- `grep -rn 'as any' src/ web/src/` 必须为 **0**。
- `as never` 目前有 **4 处**(3 个文件):`src/platform/infra/providers.ts` 那处是文档化的 generics collapse 例外;`src/platform/transport/http.ts` 与 `src/platform/transport/hub.ts` 里的是把**未校验的字符串硬塞进联合类型** —— 新增前先想清楚,别照抄。
- 需要类型收窄时写 module-level type guard,不要用断言糊过去。
- **不要改 `tsconfig.server.json` / `tsconfig.web.json` 的 `rootDir` / `include`** —— 会破坏 `dist/src/cli` 的 bin 路径。所有 dist 路径都含 `src/`(如 `dist/src/cli/index.js`)。
- server 侧**禁 value import** `@shared/*`(`import { X } from "@shared/..."` 会把 shared 拉进运行时依赖图);**type-only import 允许且推荐**。
  ⚠️ 真正会坏的地方是**产物起不来**:`@shared/*` 只是 tsc `paths` 别名,发到 `dist` 的 JS 里 Node 解析不了
  (`ERR_MODULE_NOT_FOUND`),而 tsc / vitest / build 全是绿的。**哨兵** `tests/platform/runtime-imports.test.ts`
  (把 `src/**` 转译后查产物里的 import 说明符)—— 2026-10-06 撞过一次之后这条纪律一直没有哨兵,
  2026-12-07 批 5 的两个文件又撞了一次,才补上。
- 引用 API 字段 / 函数签名前先 grep 源码或读类型定义,**不凭记忆**。

## 工作方式

### 决策自主

- **可逆、有依据的决策:直接做完再汇报,不要把选项抛回用户。**
- ~~jev 闸门~~ **已删(2026-11-10)**:jev 的接口返回 HTTP 451(`Typesafe is not available in your region`),skill 与 `~/.pi/agent/extensions/jev-check.ts` 一并删除。⇒ **决策自主靠论证,不靠外部打分器**:有依据就自己干并汇报(把「为什么这么选」写进汇报),只有下面四类才问用户。
- 只有四类才问用户:**不可逆操作、审美/主观偏好、只有用户知道的信息、高风险(资金/个人/团队)**。

### 委派

- 大的、bounded 的编码任务派 subagent;文档更新、小 refactor、验证类工作主会话直接做(委派 overhead 不值)。
- 委派 prompt 必须 **self-contained**:坐标(HEAD/基线)+ 做/不做清单 + 验证步骤 + 报告要求。
- **显式禁止 subagent 再派 sub-worker**(父等子 → idle watchdog 双杀的已知死亡模式)。
- 大任务要求第一件事 commit `wip:` 检查点;进程被杀 ≠ 任务失败,以 git 状态为准。
- 后台任务派出后不要 sleep 轮询,等完成通知,期间做其他独立工作。

### Git

- **push-first**:commit 后尽快推,不攒批。
- **git 是唯一进度真相**:DSH 的 `[running]` 不代表在干活 —— subagent 首轮 LLM 永不返回、状态永久 running、磁盘零落盘的情况已发生过三次。以 `git log` / `git status` / 落盘文件为准,不以进程或工具自述为准。

## 仍然成立的教训(与具体代码无关)

1. **改提示词前先确认它真的到达模型**(7-B:提示词「落地了但没人读」)。现在由 `src/platform/runtime/promptAssembly.ts` 装载 + `platform smoke` 的缺失单元告警承载 —— 但注意上面的新数据目录警告。
2. **「升级集合」与「解除架构约束」是两件事**(7-E 裁决):集合文件永远突破不了 ceiling。判定落在 `src/platform/harness/authorize.ts`,读盘落在 `harness/toolSet.ts`,接线落在 `runtime/boot.ts` 的 `toolSetFor`。
   **「代码里写了逻辑」不等于「它有读者」** —— 这套判定曾经完整、正确、**零生产调用方**,于是盘上那份 JSON 改了没有任何效果,而界面上只显示 ceiling,看不出来(批次 19 修掉)。
3. **`thinking` 与 `text` 必须是两条流**(7-I):判据写错会让内部推理被当成正式回复展示给用户。现在 `src/platform/runtime/turn.ts` 显式分开,事件类型见 `shared/types/platform.ts`。
4. **新写任何失败分支前先问:事后能不能从产物里看出当时发生了什么?**(7-N)。见不到的现场等于没有现场。
5. **失败必须留现场,且不要惩罚「不携带错误信息的偏差」**(7-D/7-M:模型只是把信封摆错了外层,拿「解析不出来」惩罚它等于因为没贴邮票就烧信)。

## 三类静默失败(真事故,永久警惕)

1. **`CREATE TABLE IF NOT EXISTS` 撞名时静默无操作** —— 新表根本不会建出来,报错落在下游(批次 5 真实事故:表没建成,错误报在索引上)。**加表前先查名。**
2. **shell `&&` 短路、`python str.replace` 不匹配都会静默不执行**,而你打印的成功信息会是假的。**追加 / 替换类操作必须逐项验证结果,不能靠退出码或自述。**(已复现:`"hello".replace("不存在的目标", "X")` 原样返回、脚本退出 0、一个字节都没改。)
3. **检查 / 脚本本身也会静默出错 —— 一个坏掉的检查不等于「检查失败」,它可能返回一个看起来正常的错误答案。**
   本项目的实例(2026-10-04 死文件检测,同一轮里错了两次):
   - **工具/模式选错**:用交替模式去判「有没有引用」,模式在该 grep 构建上不报错、也不匹配 → 静默 0 命中 → 报出「80 个文件全都无引用」。**那个结论是假的,而它长得像一次成功的检查。**
     ⚠️ 这条与机器有关:本机 `grep (BSD grep, GNU compatible) 2.6.0-FreeBSD` 实测**支持** `\|` 交替 —— 所以「换个环境跑同一条命令」也不能作为自检。
   - **模式写错**:第二次换了模式,依然返回自信的 0 命中(已复现:对已知含 `ROLE_SPECS` 的文件,把模式写成 `ROLE_SPECSX` 就得到 0,且没有任何错误)。
   - **静默不改**:`python str.replace` 找不到目标串时不报错、不写改动 → 你以为改了,文件其实没变。
   - **装饰性变异**(2026-10-22 新增,provider 故障批次复核时栽了两次):在语句**前面**加个注释(`/*MUT*/ disposeAllSessions(...)`)—— **注释不会让语句失效** ⇒ 调用照常发生 ⇒ 「改坏了却全绿」是假的,其实是「**根本没改坏**」;而且 `str.replace` 不匹配时**静默不执行** ⇒ 两者叠加 = 一条**从未生效**的变异被当成「测过了」。⇒ **变异必须真的移除/改写语句,且必须断言「改后那一行确实变了」。**
   - **「变红」不等于「判据有效」**(2026-10-26,Wave 4 新增):变红可能是**语法错**或**编译错** ——
     实测两条:① 把一个 `<span>` 插成 `<section>` 的**兄弟** ⇒ JSX 不合法 ⇒ 整份测试文件
     `Transform failed` ⇒ 「红」了,而判据**根本没被问到**;② 把守卫 `{subject !== null && (`
     改成 `{true && (` ⇒ `subject` 不再被收窄 ⇒ TS 报错 ⇒ 同样是**编译红**。
     ⇒ 变异自检脚本现在**额外判「红的原因」**:输出里有 `Transform failed` / `Failed Suites`
     ⇒ 这条变异**不算数**;⇒ 变异必须**保持语法与类型合法**,且真的让某个**断言**失败。
     ⚠️ 这是第 3 类静默失败的**第四种形态**:检查红在别的地方,而检查本身没被问。

   **做法:每个诊断先拿一个已知答案的样本自检 —— 一个必须命中的正样本 + 一个必须不命中的负样本。两个都对上,才用它去看别的。**
   判据不是「跑完了没报错」,是「它对已知样本给出了正确答案」。
   ⇒ **推论:「测试是绿的」在变异实测过之前不算数。**

## 明确不存在的东西(别再找)

- **路径**:`src/server/`(批次 19 已连空目录壳一起删掉)、`src/shared/jsonRepair.ts`、`shared/prompts/`(4 个 md / 536 行)、`scripts/diagnose.mjs` 与 `npm run diagnose`(批次 19 删)、`tests/agents|cli|server|shared|storage|tools/`、根目录的 ARCHITECTURE.md 与 PLAN.md(都已删除)。
- **角色**:communicator / planner / executor / critic / harness_manager / memory / reflection;以及 **`worker`**(2026-10-08 已一分为二,见「五个角色」)。
- **机制**:`ROLE_CEILING` / `FACTORY_SETS` / `LEGACY_TOOL_SETS` / `enabledTools` / `MessageBus` / `BlackboardScope` / `orchestrator` / `kernel` / `completeSimple` / `toolLoop` / `PI_OFFLINE` / `blackboards` 表 / `fragments_vec`。
- 这些名字在 `src/` 里**只剩注释里的历史说明**,没有任何活代码。看到它们说明你在读注释,不是接口。

## 甲方打扰闸:提问必须锚定目标 + 并发上限(2026-11-15 · 机制)

> **用户裁决**:「BM 需要针对提问严格控制对用户的打扰,根据项目的目标判断是否需要追问用户」。

此前 `ask_client` 是**出站即达**(没有任何机制门),只靠工具描述里的自律条款。
现在两道机制门在 **`ask_client` 工具内部**(不是提示词层):

1. **并发上限 2**:同项目未答提问挂满即拒(`open_question_limit`)—— 卡住的是
   「此刻挂在甲方那里的」,不是生命周期累计(长项目不受惩罚)。答掉一条名额即腾出。
2. **判据锚点必填**:新增必填参数 `blocks` —— 必须引用**项目目标原文**的 ≥10 字
   连续片段(归一化后包含判定)。与目标对不上 ⇒ `goal_anchor` 拒绝,并指引
   「先用 project_update 把判据写进目标」(BM 持 project.update,它自己能修)。
   通过后锚点前置进提问正文:`【卡住的判据:…】` —— 甲方在待答卡片上第一眼
   看到卡住的是哪条判据,不用自己脑补问题与目标的关系。

- **tell_client 不受闸门影响**(单向播报不占提问名额 —— 打扰预算只管
  「等甲方拍板」的问题);
- 拒绝消息就是给 BM 的自查指引(等作答 / 补目标 / tell_client 说明情况);
- 常量集中在 `tools/client.ts` 文件头(`MAX_OPEN_CLIENT_QUESTIONS = 2` /
  `ANCHOR_MIN_CHARS = 10`);
- 回归:`tests/platform/client-ask-gate.test.ts`(7 条:上限/腾出/tell 不受限/
  缺锚点/短锚点/对不上/通过带锚点头)。

## 结构化验收判据:以终为始的工程化(2026-11-15 · migration 031)

> **用户课题**:「植入系统性的方法:定义问题、第一性原理、定义什么叫做好的指标、拆解问题、快速高效实现」。
> 柯维 H2「以终为始」(一切事物先有心智创造再有物理创造)的**数据结构化**落地。

- **migration 031**:`projects.acceptance_criteria`(JSON 数组,纯加列带默认,
  与 030 同一条先例;不自动从 goal 抽取 —— 平台做不到,诚实留空)。
- **project_open 必填 `criteria`**(≥1 条,每条可检验,自动去重):没有判据的
  项目 = 「做完没做完」只能凭感觉 —— 这个门把它挡在立项外。
- **消费方**:① 质检/交付自检逐条对照(工作项描述里嵌);② `ask_client`
  锚点升级:**blocks 必须命中某条结构化判据**(空判据项目拒并指引 BM 先补
  —— BM 持 project.update 能自己修);③ `project_read` 输出逐条判据。
- **goal 文本保留**(自由叙述),判据是**结构化层**;旧项目 criteria=[] =
  「还没有结构化判据」,诚实呈现不伪造。
- HTTP 立项端点:`criteria` 可选,缺省把 goal 整体作为单条(避免空判据的
  伪结构);`project_update` 可改判据(BM)。

## AgentRuntime 端口:运行时可替换(2026-11-13/14 · Wave A)

**用户原话**:「我希望这个 harness 是一整套,未来比如现在用的是 pi,未来换 DS、
换 Coze 或者换其他的什么,都能快速做适配。」

### 现状(A1+A2 已落地)

pi 的耦合已**全部收编**进 `src/platform/runtime/agentRuntime/pi/` 五个文件
(session 工厂与 4 个内部坑 / events 翻译 / toolsAdapter 工具壳 / mcpConfig /
providers),全仓 grep `@earendil-works` 在 `src/` 里**只命中这个目录**
(`tools/briefs.ts` 一句注释除外)。端口 = `agentRuntime/types.ts`
(`RuntimeSession` / `RuntimeEvent` / `RuntimeSessionFactory`),**禁止 import
任何具体运行时**。

- **turn.ts / execution.ts / serve.ts 只认 `RuntimeEvent`**(平台自己的事件词表:
  text/thinking delta、message_end、tool_start/end、agent_settled/agent_end、
  auto_retry_*)。pi 方言的翻译在 `pi/events.ts`(`normalizeSessionEvent`)——
  它是**全仓唯一**读 pi 事件形状的地方;未消费的方言事件在适配器里丢弃。
- **宽容读取**:`message_end.message` / `tool_end.result` 保持 unknown,
  值形状容错读法(T1 教训:字段名不进编译期断言);翻译器对裸事件不抛
  (归 other)。
- **DI 缝的方言约定**:`ServeOptions.createSession`(测试注入缝)说的是
  **pi 方言**(返回 `AgentSession`)—— 因为它替换的是 pi 工厂本身;
  `createPlatformSession` 在出口统一 `wrapPiSession` 翻译。⇒ 宿主级测试的
  假会话**继续说 pi 方言**(夹具不用改),直调 runTurn 的测试说 RuntimeEvent。
- **A2 的教训(差点冤枉夹具)**:换词后 8 个宿主测试红,根因不是夹具,是
  **包装器把宿主注入的 RuntimeEvent 方言事件当 pi 方言二次翻译**——
  裸 `message_update` 让翻译器读了 `assistantMessageEvent.type` 抛错。
  修法 = 翻译器宽容读取 + 宿主夹具保持 pi 方言;插桩(DEBUG_EV/EMIT/SUB)
  一上,时序与方言立刻现形。⚠️ 插桩要写 `process.stdout.write`
  (console.log 会被测试的 spy 吞掉)。

### 还没做的(如实记)

- **模型目录仍来自 pi-ai**(`pi/providers.ts` 的 `resolveModel` /
  `builtinProviders`):换运行时 = 新适配器自带目录;平台自建 model registry
  (顺带消灭 `scripts/patch-model-catalog.mjs` 这笔 postinstall 债)是 B 波,
  未做。
- **`thinkingLevel` 仍是「存了没接线」**(settings 里有、没传给会话)。
- **`pi/providers.ts` / `mcpConfig.ts` 的 provider id 闭合集** = pi-ai 的
  builtinProviders —— 新运行时若无同名录,要做 id 映射。

## 按角色配模型(2026-12-04 · 批次 2.0 目录 / 2.1 接线 / 2.2 刹车按条目)

**用户目标**:「研究员用较好的模型产出调研报告 / 设计方案 / 技术方案,工程师再用小模型
编码,来节省 api 的花销」。真机事实:全员此前跑在同一个模型上,而**工程师一个人占了
绝大部分 token**(缓存读 6.2 亿 / 全组织约 6.8 亿)—— 所以这个改动的价值是
「敢把默认模型换成强模型而不至于账单爆炸」,不是立刻省钱。

### 判据落点(各只有一处)

| 判据 | 落点 |
|---|---|
| 角色 → 用哪个条目 | `Settings.roleModels`(`角色 → providers[].id`);**唯一读法**是 `infra/settings.ts` 的 `sanitizeRoleModels`(读盘与写入两侧共用)—— 未知角色 / 非字符串 / 空串 / **指向不存在条目**的 id 一律**丢**,不报错(与 `activeProviderId` 的回落纪律同一条) |
| 此刻用哪条 | `serve.ts` 的 `entryForRole(role)`:**运行期降级借用 > `roleModels[role]` > 默认(`activeProviderId`)** |
| 模型槽 | `modelSlotForAgent(agentId)` —— 模型 / apiKey / thinkingLevel **三者同源**(分开取会出现「模型是 A、key 是 B」) |
| 写设置后丢哪些会话 | `reapplySettings(before, disposeAll)`:按**条目指纹**只丢**变了**的角色;工作目录 / 显示名变了才全丢 |
| 降级 | `failoverCandidatesFor(agentId)` / `degradeProviderFor(agentId, …)`:候选与「故障过谁」都**按角色分桶**,只丢那个角色的会话 |
| 刹车 | `runtime/providerBrake.ts` 的 `states: Map<条目 id, BrakeState>` —— **按 provider 条目分桶**(2.2);`isBraked(entryId, now)` / `noteProviderFailure(entryId, kind, now)` / `clear(entryId?)`(不传 = 全清,只有用户改设置才那样)。排空器那道闸从「整个平台一个闸」改成 `DrainDeps.entryBraked(agentId)`:**按待办过滤**,被刹住的待办不 bumpAttempt、不算一次派发;全部待办都被刹住才算 `stopReason: "braked"` |

⚠️ **`reapplySettings` 的 `before` 必须是写之前取的指纹** —— 第一版在写完之后才取,
前后永远相同 ⇒ 谁都不丢,而界面上一切正常(`tests/platform/role-model-host.test.ts` ② 抓到的)。

⚠️ **降级从平台级改成角色级**:原注释写「per-session 换 provider 会让五个角色跑在不同
模型上 —— 那不是降级,那是分裂」,那句话在**一个全局模型槽**的前提下是对的;按角色配
模型之后五个角色本来就跑在不同模型上,而一次强模型限流把工程师的小模型通道一起掀走
才是真的分裂。

⚠️ **`thinkingLevel` 是 per-条目字段**:两个角色映射到同一条条目就共享思考档;要不同档
就建两条条目(同 provider + 同 model)。另:它此前**没有枚举校验**(脏值原样进 SDK),
本批补了 `isThinkingLevel`(读盘与写入两侧)。

⚠️ **`/api/health` 的 `modelId` / `provider` 仍是 boot 快照**(`serve.ts` 的
`createPlatformApp` 入参),按角色配模型后它只代表**默认条目**,且设置改了不会跟着变
(既有的缺口,本批没顺手改 —— 改它要动 HTTP 契约)。

### 还没做的(如实记)

- **降级成功不再清任何刹车**(2.2):故障那条可能仍被别的角色用着(它们该继续退避);
  备用那条若自己也在退避期,`entryBraked` 会让这个角色的待办先等着。
  ⚠️ 一次**成功收尾**只清**那一轮用的条目**(`clear(entryId)`)—— B 通了不代表 A 的额度也回来了。
- **金额估算没做(如实记)**:目录标价按 `(provider, modelId)` 查,而 `turn_usage`
  **只有 `model` 列、没有 provider 列** —— 同 id 多家时(实测 `glm-5.3` 在 `zai` 与
  `zai-coding-cn` 都有)只能猜,那会把「估算」变成编造。要做就得给 `turn_usage` 加
  `provider` 列(新迁移 + 写入侧把这一轮用的条目 id 传进去),单独一批。
  用户此前裁决「只显示 token 数,不显示金额」仍然成立。
- 模型目录**没有 MiniMax-M4**(pi-ai 最新 1.8.0 也没有);`glm-5.4` 靠覆盖层补(批次 2.0)。

**回归**:`tests/platform/role-models.test.ts`(13)· `tests/platform/role-model-host.test.ts`(9)
· `tests/platform/provider-brake.test.ts`(24,含「两条条目互不连坐」「成功只清那一条」)
· `tests/platform/usage-repo.test.ts`(26,含「按(角色,模型)分组」「不受 dayLimit 截断」)
· 变异自检 `.probe/mutation-role-models.py`(**9 条**)+ `.probe/mutation-brake-per-entry.py`(**7 条**)
+ `.probe/mutation-usage-by-model.py`(**4 条**),
全部被**点名的**测试抓住(这两个文件的基线里没有「陪跑的红」,但仍按点名判)。

## 业务经理跨项目对话 + 项目列表(2026-12-04 · 批 1.0 起)

> ⚠️ **2026-12-06(领域模型重构批 4)起这一节描述的是过渡形态**:「一条跨项目的流」与「发给谁」已退役,
> 业务经理页 = **对话历史 + 单条对话**(见「领域模型重构批 4」一节)。这一节里**仍然成立**的是:项目不依附对话、
> 行动区是全局的(每行带项目名、是真链接)、`GET /api/bm/actions` 那条读面;关于「拼流 / 范围 / 说话对象」的段落是历史。

**用户目标**:「把业务经理单独独立出来,业务经理管着非常多的项目,项目作为一个列表,
而不是和业务经理的对话有关系」。

**领域层的硬事实(决定了这件事只能分两步走)**:消息归属项目只能经会话一跳
(`session_messages` 没有 `project_id`);`artifacts` / `client_questions` /
`delivery_verdicts` / `dispatch_events` / `dispatch_attempts` / `queued_client_messages` /
`wakeups` / `duties` 的 `project_id` **全是 NOT NULL**;业务经理必须是项目成员才拿得到
工具面;25 个工具的入口门 `requireProject`;排空器 8 条业务经理规则从项目花名册找人。
⇒ **「业务经理不属于任何项目」要动 schema + 25 个工具签名 + 排空器 + WS 协议,本轮不做**;
本轮做的是**产品面解耦**:一条跨项目的业务经理对话(读面合并,存储不动)+ 项目列表。

> ⚠️ **2026-12-05 更正(领域模型重构批 2,migration 043)**:上面「本轮不做」的那件事**已经开工** ——
> 存储层先改:对话挂的项目可空、`queued_client_messages.project_id` 可空(上面那张清单里它不再全是
> NOT NULL);运行时 / 25 个工具 / WS 协议在批 3、批 5 换。这一节说的「一条跨项目的流」是**读面合并**的
> 过渡形态,批 4 退役。见「领域模型重构批 2」一节。
>
> ⚠️ **2026-12-06 更正(领域模型重构批 3)**:运行时与 WS 协议**已经**按对话说话 ——
> `send { conversationId, content }` / `interrupt { conversationId, channel }`,忙闩与会话池的键 =
> 对话挂的项目(没挂项目 = 这条对话自己)。这一页**前端一个字没改**,仍发 `send { projectId }`:服务端在
> `transport/hub.ts` 的 `resolveSend` 里翻译(过渡形状,批 4 随这一页重做一起删)。立项之后**那条对话自己
> 变成项目对话**,不再把接待段的消息搬走 —— 下面几段里「接待会话的消息被搬进新项目」的说法从此是历史。
>
> ⚠️ **2026-12-06 更正(领域模型重构批 5)**:工具层**已经**跟上 —— 业务经理在任何一条对话里都能办任何一个
> 项目的事(调用参数里的 `projectId`)。上面「25 个工具的入口门 `requireProject`」「业务经理必须是项目成员才
> 拿得到工具面」两句对它不再是约束的全部:工具面不收窄,**每次调用**按点名的那个项目校验存在与成员。
> 见「领域模型重构批 5」一节。

### 批 1.0:判据收口(已完成)

| 判据 | 之前 | 现在 |
|---|---|---|
| 答复记在谁名下 | `serve.ts` 写死 `answeredByAgentId: "bm"` —— 组织表换 id 时**静默归错人** | 读 `clientFacingAgentId(db)`;读不到就报 `no_client_facing_agent`,不拿写死的 id 顶上 |
| 前端判「谁面向甲方」 | `channelContextOf` 读**项目成员表**(`GET /api/projects/:id/members`)—— 跨项目对话里没有「当前项目」这个前提 | 读**全局** `GET /api/agents`(`AgentDirectoryEntry`:id / role / displayName);`channelContextOf` 的输入键 `members` → `agents` |

⚠️ **判据本体(那个常量)有两处读,各回答一个不同的问题**:`hub.ts` 的
`clientFacingAgentId`(**谁是**面向甲方的那个 agent)与 `serve.ts` 的 `channelForAgent`
(**这个** agent 是不是面向甲方)。哨兵钉住这个数 —— 多出第三处就红。

⚠️ **与批准方案的偏差(如实记)**:方案里写的是「`SessionMessageView` 加 `agentRole`」,
实现改成**全局 `/api/agents` 读面**。理由:角色本来就是全局的(`agents` 表不属于任何项目),
而给消息加字段要同时改 REST 视图 + WS 事件面(`message_start` / `message_end`)+ 三处调用点,
收益相同、代价高得多;判据落点仍然只有一处(`channelOf` 的 `rolesByAgentId`)。

**回归**:`tests/platform/client-facing-judgment.test.ts`(3,源码级哨兵)·
`tests/web/channel-*.test.ts` / `composer-channel-status.test.ts`(输入键改为 `agents`,62 + 9 条)
· 变异自检 `.probe/mutation-client-facing.py`(**3 条,全部被点名的测试抓住**)。

### 批 1.1 + 1.2(a):跨项目读面(已完成)

| 读面 | 给什么 | 形状 |
|---|---|---|
| `GET /api/bm/messages?project=&limit=&beforeAt=&beforeId=` | 业务经理那条流的**一页**:接待 + 所有项目的主对话 / 另开的线 / 交付线,按 `(createdAt, id)` 升序 | `BmMessagesResponse` = `messages` + `more`。`BmMessageView` = `SessionMessageView` + `projectName` + `sessionLabel`(交付线用**交付物标题**)+ `sessionKind`。`limit` 是**全局窗口**(所有会话合起来最新 N 条,缺省 200);`more` 为真时拿手上最旧那条的 `(createdAt, id)` 当游标再取一页 |
| `GET /api/bm/actions` | 每个项目一份表态事实 | `BmProjectActions[]`:`questions` / `closedProjectQuestions` / `answered` / `awaitingAcceptance` / `recentDeliveryVerdicts` / `unconfirmedCount` / `unconfirmedWorks`(整份 —— 确认开工那张卡要用)/ `confirmedWorks`(**只留确认时刻**)—— 三个清单都按项目分家(串了 = 把乙项目的待办显示在甲项目名下) |

⚠️ **读面不下判断**:哪些是「待你动作」、哪些塌缩成一行事实,判据仍然只在
`web/src/entities/streamCards.ts`(`actionItemsOf` / `streamFactsOf`)—— 判据只有一处,读面可以有多份。
它复用既有的 view 构造器(`toProjectDetail` / `listAllClientQuestions`),不另写一套。
工作项拆两份也是为它:整份 `WorkView` 随跨项目事实下发,等于「每个项目、每次回合收口都重拉全部工作项」。

⚠️ **窗口先筛后切**(`repo/sessions.ts` 的 `listBmStreamRows`):主对话会话里**多数行是内部推演**
(实测一个用户库:48 条里 14 条上得了甲方通道,其余是 `execute_work` / `review_work` / … 叫醒的回合)。
先取「最新 N 条」再由前端滤通道 ⇒ 窗口里几乎全是内部行、更早那些本来上得了屏的消息被挤在外面,
跨项目时按项目数放大。⇒ 窗口切在「可能上甲方通道」的行上。

⚠️ **预筛是前端的超集,不是第二份判据**:它只排除「有说话人、不是甲方 / 平台通知、回合封套、
待办类别不在 `CLIENT_FACING_TODO_KINDS`」的行 —— 前端 `channelOf` 对这一类**无论谁说都判内部**;
那个集合从 shared 同一处 import(值导入走相对路径,理由见 `host/serve.ts` 同一处 import 上的说明)。
**跨边界哨兵** `tests/web/bm-stream-surface.test.ts`:全组合矩阵里,服务端没交出来的每一行,
前端那份判据必须也判内部。**它第一次跑就红了 60 行** —— 预筛漏了「说话人为空 ⇒ 前端无条件判
甲方通道」那一步(`(agent_id NULL, kind assistant)` 这种形状现实里写不出来,但「预筛是超集」
这条性质不该押在库里没有 CHECK 保证的约定上)。

⚠️ **写的时候被测试抓到的**(都在修好之后才提交):
1. **接待会话会被静默丢掉**:`listAllSessions` 的 SQL 是 `project_id IS NOT NULL` ——
   第一版只迭代它,于是「立项前那段对话」从业务经理的流里消失,而屏幕上看不出来。
   (现在是一条带 JOIN 的查询,接待会话是 `project_sessions` 里 `project_id IS NULL` 的一行,天然带上。)
2. **`?limit=`(空串)交出空窗口**:`Number("")` 是 **0**。「参数写错」与「一条消息都没有」在屏幕上
   长得一样 ⇒ 空串单独挡,解析不了的值一律退回缺省;游标只给一半不是一个有效坐标 ⇒ 当第一页
   (这条只判一处:在 `listBmStreamRows` 里 —— 视图层那份重复的守卫是变异自检查出来后删掉的)。

⚠️ **第二键的夹具是故意摆的**:SQL 对并列键的次序不确定 —— 三个同毫秒的行按 `a, c, b` 写入
(既不是 id 顺序、也不是它的反序),「把第二键删掉」这个变异才一定会变红。

**已知上限(如实记)**:流读面每次调用扫一遍 `session_messages`(过滤条件不可下推,
表上没有 `(created_at, id)` 索引)。今天是几千行的量级(毫秒级);到十万行量级再补索引。

**回归**:`tests/platform/bm-read-faces.test.ts`(19:归并 / 全序 / 标签 / 全局窗口 / 预筛 / 游标 /
三清单分家 / 工作项拆两份 / HTTP 面)· `tests/web/bm-stream-surface.test.ts`(2,跨边界)·
变异自检 `.probe/mutation-bm-read-faces.py`(**17 条,全部被点名的测试抓住**;
store 那一半提交时补到 **23 条**)。

### 批 1.2 · store(已完成,e72c0e2)+ 界面这一半(2026-12-05)

**界面上的形态**:左栏导航第一项从「对话」改名「**业务经理**」(仍 5 项,`about-page` 钉住);
那一页 = **一条流**(接待那一段 + 所有项目的主对话 / 另开的线 / 交付线,按时间升序);
左栏 = **一份项目列表**(只有一级:对话线二级、接待入口行、「另开一条」都退场)。

| 面 | 之前 | 现在 |
|---|---|---|
| 「在看哪个范围的对话」 | store 里隐式的 `projectId`,地址不记 | **地址**:`#/chat?project=X` = 这条流的范围;不带 = 全部对话。store 的 `projectId` 仍只由 `useProjectCoordinate` 按地址切(全应用唯一一处,没动);**对话页自己不改地址**,「看全部 / 只看这个项目」经 `onScope` 交给 App |
| 消息流 | 一个项目 `kind='main'` 那一条 | `GET /api/bm/messages` 的一页 + 顶部「加载更早的消息」往回翻(`more` + 游标在 store);换组处一行小标题(`streamGroupLabel`:接待 =「谈新项目」;看全部时主对话标项目名、别的线标「项目 · 线名」;只看一个项目时主对话**不标**、别的线只标线名) |
| 说话对象 | 恒为「当前项目」 | 判据 `chatTargetOf`(`entities/bmStream.ts`)**六态**:地址点名了项目 ⇒ 锁到它(列表里找不到 / 列表读不到 / 正在切,各自如实说,输入框禁用、占位各不相同);没点名 ⇒ 输入区「发给」下拉(缺省「不指定项目 · 谈新项目」= 接待会话) |
| 行动区(四类表态) | 当前项目的 | **跨项目**:每个项目各跑一遍 `actionItemsOf` 再按锚定时刻归并(`bmActionRowsOf`);看全部时每行带项目名(**真链接** ⇒ 那个项目的范围),只看一个项目时不标 |
| 塌缩事实 | 当前项目的 | 跨项目归并(`bmStreamFactsOf`,看全部时每条带项目名);**只摆已加载窗口里的**(`factsInWindow`:比手上最旧一条已落库消息还早的不上屏 —— 否则一进页面就堆在流的顶上;翻到头了就不再裁) |
| 表态事实的取数 | `useProjectDetail` + `useClientQuestions` + `useWorks` | `useBmActions()`(`GET /api/bm/actions`;随 `projectsRevision` 重拉,**重连对账也推一次** revision —— 断线期间到的提问靠它回来) |
| 左栏 | 项目(一级)+ 对话线(二级)+ 顶上一行接待入口 | **只有项目列表**(分组判据 `groupProjects` 没动);「+ 谈新项目」= 去对话页、不指定项目;**在对话页点项目 = 改地址去那个项目的范围,别的页点项目 = 只换当前项目**(`onOpenChat` 只在 chat 路由给) |
| 导航徽标 | — | 「业务经理」那一项的徽标 = 所有项目的 待答 + 待验收 |

⚠️ **判据只有一处,没破**:哪些算「待你动作」、哪些塌缩,仍是 `entities/streamCards.ts` 的
`actionItemsOf` / `streamFactsOf`(一个字没改);新层只做「逐个项目跑 + 归并 + 标项目名」。
跨项目事实只带得到工作项的几个字段 ⇒ `StreamCardsInput.works.data` 的类型收窄成 `Pick<WorkView, …>`。

⚠️ **读不到 ≠ 没有**(四处):① 流没取回过 =「加载中…」,读不到 =「对话读不到:…」+ 重试,
真空才是空态;② **手上有东西、但最新一段没取到** ⇒ 底部一行「最新的消息没取到」+ 重试,不静默;
③ 地址指向不存在的项目 ⇒ 页头「找不到这个项目」+「看全部」(找不到时它正是出路);
④ 项目列表读不到 ⇒ 「项目列表读不到」,不说成「正在切」。

⚠️ **滚动两条**(单测量不了布局:源码哨兵 + 真机走查钉):换范围 ⇒ 归零到底部,**不依赖容器**
(上滚着切项目也要落到新范围的底部);往回翻出来的一页插在视口上方 ⇒ `scrollTop` 顺移增长量
(浏览器自带的滚动锚定关掉 `overflowAnchor: "none"`,否则挪两次),**只对「往回翻」顺移**,
新消息到达不顺移。

**与批准方案的偏差(如实记)**:没有新建 `features/bm/` 目录 —— 判据层落在 `entities/bmStream.ts`,
渲染沿用 `features/chat/{ChatSurface,MessageList,ActionRail,StreamFacts}.tsx`(卡身与流都在那里,
换目录等于白搬一遍);输入区的「说的是哪个项目」做成了「发给」下拉 + 「只看这个项目」;
项目页的「在业务经理对话里看这个项目」是页头的「← 对话」链接。

⚠️ **对话页必须撑满页卡 —— 真机走查抓到、master 上就有的缺陷**。V2 外壳把每一页包在一层整页滚动的
容器里(`App.tsx` 的 `page()`:`overflow-y-auto` + `height: 100%`),而对话页的根节点只有 `minHeight: 0`、
不定高 ⇒ 被消息撑到内容那么高。实测(视口 960):**master 的构建**选一个有历史的项目之后页面卡高
6446 px、**输入区在 6437 px 处**;换成跨项目那条流之后是一万四千多像素,而页面卡是 `overflow: hidden`
⇒ **连滚动条都没有,说不了话、表不了态**。修法一行:根节点 `height: "100%"`,让**只有消息列表**滚动
(修后:列表 687 px 内部滚动,行动区 781、「发给」826、输入框 881,全在视口里)。
⇒ 与「测试是绿的在变异实测过之前不算数」同一类:**源码级哨兵 + 单测全绿,真浏览器里页面是不可用的**
—— V2 批次表里写的「真机走检」没有抓到它。现在钉了一条源码哨兵(`bm-page.test.ts`「对话页撑满页卡高度」)
+ 变异 C9;布局本身仍然只有真机能验。

⚠️ **中间那一次提交单独检出是坏的**:e72c0e2(store)之后、界面这一半之前,旧对话页还在读 store 里
已经删掉的字段 ⇒ 真浏览器里**白屏**(`Cannot read properties of undefined (reading '<projectId>')`),
而全量测试是绿的(`tests/web` 不渲染 store 驱动的组件)。两次提交要一起看。

**真机走查(2026-12-05;只读实例 = 临时数据目录里的库快照 + 两个假 key 的 provider,
`--dispatch-interval 3600000`,用完即删;无头 Chrome 量 DOM)**:
- 过了的:导航 5 项 / 左栏只剩项目列表 + 「谈新项目」/ 页头「全部对话」/ 六段小标题在两个项目之间
  切换 / 行动区那一行带项目名且是真链接 / 23 条事实每条带项目名 / 点左栏项目 ⇒ 地址带范围、下拉消失、
  出现「看全部」、事实与小标题不再标项目名 / 「看全部」回去 / 行动区点项目名 ⇒ 那个范围 /
  「谈新项目」⇒ 接待 / 项目页「← 对话」⇒ 那个范围、别的页点左栏只换当前项目 / 指向空气的地址如实说。
- 往回翻页(往临时库里播种 230 条合成消息,让流超过一页 200 条):按钮在;点下去 `scrollHeight` 长 7977、
  `scrollTop` 恰好 +7977,翻页前视口顶端那条消息翻页后原地(163 → 162);翻到头按钮消失;换范围回到底部。
- 交付线:合成一条放进交付线程 ⇒ 看全部标「项目 · 交付物标题」、只看那个项目只标标题。
- 顺带:设置页「角色 → 模型」表(批 2.1)在真构建里读回正确(五项各一行,工程师那行指向 Flash 条目)。

**store 那一半(e72c0e2;提交时没在这里记)**:流 = 已落库那一层(服务端时钟)+ 本地那一层(浏览器时钟),
按 id 归并、不按时间混排;取回分「第一页 / 增量(`after` 游标)」;回显一到乐观轮换成真 id,回执丢了由
超时撤掉并如实说一句;回合收口只把可能上甲方通道的轮落进流(`turnMayReachClient` 是 `channelOf` 的超集);
重连对账覆盖别的项目里在飞的轮。`tests/web/session-rail-data.test.ts` 随左栏二级目录一起删除。

**回归**:`tests/web/bm-page.test.ts`(**59**)· `bm-stream.test.ts`(33,store)· `bm-stream-surface.test.ts`(2)。
既有哨兵同步:`about-page`(导航第一项改名)· `stream-cards` / `artifact-view`(行动区的行形状)·
`project-dashboard`(`useProjectDetail(` 不再出现在对话页,`useBmActions(` 恰一处)· `interrupt-stop`(左栏只报
加载失败)· `text-budget`(总量 10,709 → **10,645**,逐文件明细在 `BASELINE`)。web 侧 70 文件 / 1064 条全绿。
**变异自检**:`.probe/mutation-bm-page.py`(**63 条,全部被点名的测试抓住**)· `mutation-bm-stream.py` 28/28。

**存量变异脚本的账(2026-12-05 第一次逐个实跑 —— 此前只做过语法检查)**:
- 这一批弄坏、已修:`mutation-interrupt-stop.py` 的 M5 / M23 / M13 与 `mutation-long-turns.py` 的 L7
  (store 那一半改了 `refreshRunning` / `resyncAfterReconnect` / 在飞登记的形状);
  `mutation-chat-no-persona.py` 与 `mutation-stream-cards.py`(路径 / 挂载点跟着改)。
- 我自己修脚本时改坏过一次、实跑才发现:`mutation-interrupt-stop.py` 的 **M13 整条被弄丢**、一半错接进 M12
  ⇒ **脚本只做 `ast.parse` 不算验过,要真跑**。
- 顺手补强(分支基点上就不咬合):`interrupt-stop` 的 M24 是空操作(改真改坏)· M25 的哨兵只查字串出现过
  (注释里也有同一串 ⇒ 改钉调用本身)· M26(传输层丢 channel)此前没有任何测试钉;`text-budget` 的 M2
  落在早已删除的页签上(换到左栏项目行);`dashboard` / `entity-spine` / `relations` / `wave1` 四个脚本
  写死 `/root/projects/sansheng`,在本机一跑即崩(改成按脚本位置算仓库根)。
- 现在逐个实跑:`bm-page` 63/63 · `bm-stream` 28/28 · `stream-cards` 8/8 · `chat-no-persona` 5/5 ·
  `interrupt-stop` 26/26 · `text-budget` 5/5 · `dashboard` 10/10 · `long-turns`(前端那 10 条)10/10 ·
  `duties` Q14 · `feishu-deliverables` F34。
- **基点上就失效、没修的(如实记)**:`wave0b` / `wave2e` / `relations` / `wave1`(指向 V2 重做之前的路径,
  文件早已搬家);`entity-spine` 的 M6 / M8(成员页 / 项目页重做后锚点没了;其余 6 条咬合)。
  `long-turns` / `duties` / `feishu-deliverables` 的**平台侧**那几百条这次没重跑(这一批没动那些文件)。

**还没做的 / 没验证的(如实记)**:
- **真模型下的流没在浏览器里看过**:走查用的是假 key,没有任何真回合 ⇒ 回合进行中的消息经 WS 进流、
  乐观上屏、回执超时撤回、补话提示这一条线只有单测 + 变异,没有真机样本。第一次真用的时候要盯它。
- 当前库里待答 / 待验收都是 0 ⇒ 导航徽标与「在等你」分组没在真机上见过(单测 + 变异 S4 / S5);
  窗口外的事实裁剪同理(库里的事实都在窗口内)。
- 「另开一条」没有入口了:`GET /api/sessions`、`GET|POST /api/projects/:id/sessions` 三个端点前端已无读者
  —— 删不删单独一批;`http.ts` 里两处注释还写着「左栏二级目录」,没改。
- 「业务经理不属于任何项目」那条更深的路(schema + 工具入口门 + 排空器 + WS 协议)没动(见本节开头)。
- 行动区跨项目之后的**上下文割裂**风险(方案里点名的):每行带项目名并能跳过去,是现在的全部缓解;
  好不好用要真用过才知道。
- 别的页面仍是整页滚动(V2 外壳的既定行为),这一批只修了对话页。

## 历史文档(读之前先知道它描述的是什么)

- `README.md` 已于批次 19 **改写为现行系统**的说明(角色 / 2718 / `platform-serve` / 验证链)。它不再是历史文档。
- `docs/TROUBLESHOOTING.md` 已于批次 19 改成一份**「已失效」说明**:原文描述旧系统(读 `blackboards` / `conversations`,那两张表已被 `011_drop_legacy.sql` DROP),配套的 `scripts/diagnose.mjs` 与 `npm run diagnose` 已删除。**不要照着它排查**,它现在只做两件事:标出失效原因、把仍然成立的教训指回本文。原文逐字在 git 历史里:`git show e3d2812:docs/TROUBLESHOOTING.md`。
- `docs/PRODUCT-DESIGN-2026-10-02.md`、`docs/CODE-REVIEW-2026-10-01.md`、`docs/AGENT-AUDIT-2026-10-03.md`、`docs/SECURITY-NOTES.md`、`MIGRATION-HANDOFF.md` 是**带日期的历史记录**(描述当时发生了什么):里面的路径、测试名、表名多已不存在。当历史读,**不要当操作手册**;也不要改它们 —— 改了是篡改。
- `MIGRATION-HANDOFF.md` 是 pi → DSH 的迁移记录;`docs/pi-memory/` 是旧记忆全量归档。

## 桌面通知(2026-11-13 · `src/platform/host/notify.ts`)

审计发现 `node-notifier` 在 package.json 里**声明零读者**(2026-10-02 起躺了六个星期),同一次审计还发现 `overdue_asks` 是断头路(调度器在广播、契约类型在、前端无人听)。这两条一起修:

- **弹什么**:① 角色提问超时(调度器,集合变化且有超时时;**清零不弹** —— 恢复是常态);② provider 降级(从谁切到谁);③ provider 刹车暂停(key 固定,多项目先后撞上只弹一张)。
- **三条纪律**(notify.ts 文件头):fire-and-forget(失败只落日志,绝不打挂调用方)· 同 key 去重 10 分钟(刹车是进程级的,播报点是每项目各自的)· 「该不该弹」是调用方的判据,这里只管「怎么弹」。
- ⚠️ **调度器的通知不走去重窗口**(key 用 `now()`):它的「集合签名」门就是去重 —— 在通知层再去重会把「新超时接在旧超时 5 分钟后出现」吞掉。
- ⚠️ **前端事件读者哨兵**:`overdue_asks` 的教训是「契约+广播+注释都在,唯独没人听」。回归:`tests/web/overdue-asks-reader.test.ts`(消费语义:当前项目推两个 revision、别的项目只推 `projectsRevision`、**不动 `activityRevision`**)· `tests/platform/notify.test.ts`(5 条)· `tests/platform/scheduler.test.ts`(通知门 2 条)。

## 收尾批(2026-12-07 · 合并到 master + 补「没做的和已知缺口」+ 全仓库走查)

> **用户原话**:「先合并一版到master吧,没做的和已知缺口,这些也都修掉吧,然后你再做一次全仓库的review,我们是要做一个企业级的superagent,在产品模块和交互设计、视觉表达上都要显得专业和高级,不要有修修补补的功能,不要有大块大块文字的低效表达。 你可以模仿自己是用户,然后走遍平台所有的功能,你自查一下问题」

**做了三件事**:① 领域模型重构六批**快进并入 master**(`2bf7beb`,**没推送**);② 把前几批记下的「没做的 / 已知缺口」逐条清掉
(下面「补掉的缺口」)—— 这一批在新分支 `feat/domain-followups` 上做;③ 以用户身份把平台走了一遍:客观是缺陷的当场修
(「走查里当场修的」),要动设计的列成提议(「走查结论与提议」),**等用户裁决,没有夹带**。

### 补掉的缺口(批 1–6 各节「还没做的」里记着的)

| # | 原来记着的缺口 | 现在 | 判据 |
|---|---|---|---|
| ① | 其余四个角色在 13 个自带 `projectId` 的工具上「参数指向哪个项目就读写哪个项目」,不校验成员 | **一次会话属于一个项目**:非面向甲方的角色,调用参数里点名了**别的**项目 ⇒ 拒。`runtime/callProject.ts` 的 `resolveCallProject` **一处守全部**;`board_list` / `board_write` 那两道旧闸留着作纵深防御 | `tests/platform/call-project.test.ts`「不是面向甲方的角色:点名了**别的**项目 ⇒ 拒…」等 3 条 · `tests/platform/bm-cross-project.test.ts` 的「其余四个角色:一次会话属于一个项目」一节(端到端,含**全量**那一条:四个角色工具面上每一个自带 `projectId` 的工具)· 变异 `mutation-bm-cross-project.py` W7 / W13 / W14 |
| ② | 没挂项目的对话里 MCP 解成零个 server(按会话解,不看调用参数) | **业务经理照它的授权解**(授权是人按角色给的,与项目无关;它在这种对话里本来就能带 `projectId` 办任何项目的事);其余四个角色仍是零(纵深防御) | `tests/platform/mcp-solve.test.ts`「没挂项目的对话里,业务经理**照它的授权解**…」「…没有授权 ⇒ `no_grants`,不是 `intake`」· `tests/platform/own-mcp.test.ts` ⑤ |
| ③ | 页面文件没搬(`web/src/routes/`) | `routes/` 目录**已删**,五个页面文件在 `features/<域>/`(内容没变,只搬 + 改路径字符串) | `tests/platform/retired-terms.test.ts` ②(目录不许回来) |
| ④ | 变异脚本台账 —— 批 4 / 5 / 6 三节各写着一句「其余 29 份没有补循环内复原、没有重跑」 | **那句话本身是错的**,已更正;41 份全部真跑过一遍 —— 见下面「变异脚本台账」 | `python3 .probe/audit-mutation-scripts.py`(只做语法解析) |
| ⑤ | 旧词「接待会话」留在约三百处注释 / 文案里,其中有**模型读得到的拒绝文案**(还在说「接待阶段只做两件事」) | 源码 / 测试 / 脚本里**不在「」里的**清零:`src` + `shared` + `web/src` 127 → 10(余下的全是点名旧东西的「」写法,判据数出来是 0)· `tests` 137 → 30 · `.probe` 63 → 7。⚠️ **文档里的历史叙述没动**(见「还没做的」) | `tests/platform/retired-terms.test.ts` ①(带自检:旧文案喂进去必须报出来、「」写法必须放行) |

- 顺带删了 `scripts/web-text-volume.mjs`:它按 `routes/*.tsx` 的路径数「默认上屏」的中文字数,目录搬走后它的清单全错,
  而它列错时是**静默不算**(`readAll()` 里 `catch { continue; }`)—— 同一件事由 `tests/web/text-budget.test.ts` 的
  逐文件基线承担(超了当场红),不再留一件会静默失准的仪器。

⚠️ **「」= 点名那个已经退场的旧东西**(前身 / 被取代 / 随之删除)—— 历史要读得出当时的名字。
⚠️ 标识符不在这一批里:`INTAKE_CAPABILITIES` / `isIntakeCapability` / `emptySolution(…, "intake", …)` 这些**改不改随 `session → conversation` 改名那一批**(要先定名)。

### ⚠️ 构建产物起不来:`@shared/*` 的**值**导入(本轮最重的一个,走查中查出)

批 5 的 `tools/conversations.ts` 与 `runtime/projectContext.ts` 各写了一处
`import { CLIENT_FACING_TODO_KINDS } from "@shared/types/platform.js"`(**值**导入)。`@shared/*` 是 tsc `paths` 里
**只在编译期解析**的别名 ⇒ 两端 tsc 全绿、全量 vitest 全绿(vitest 走别名)、`npm run build` 成功 ——
**只有 `node dist/…` 起服务那一刻才炸**:`ERR_MODULE_NOT_FOUND`(`tools/conversations.js` 在模块加载期就炸,一个请求都服务不了)。
这条纪律 2026-10-06 就写进了「编码纪律」(`host/serve.ts` 里还留着当年那次的注释)—— **声明没有读者**(同一类错误的第 2 次)。

- **修**:两处改相对路径(`../../../shared/types/platform.js`)。
- **哨兵**:`tests/platform/runtime-imports.test.ts` —— 把每份 `src/**/*.ts` 按 `tsconfig.server.json` 的选项**转译**,
  在产物的 JS AST 上查 `import` / `export … from` / 动态 `import()` / `require` 的说明符里有没有 `@shared/`;
  带自检(值导入必须被抓到、type-only 与混合导入不许误伤、`paths` 里那条别名还得在)。
  第一版用正则,把 `serve.ts` 里一句**引用旧写法的注释**误报了 ⇒ 改成查 AST。变异:把任一处改回值导入 ⇒ 当场红(实测)。
- ⚠️ **验证链缺一环**:`tsc` 绿 + `npm run build` 成功 **都不代表产物能起**。测试全走源码(vitest 按别名解析,
  `createPlatformHost` 也是源码),**没有一个用例起构建产物**;哨兵查的是转译结果,不是产物本身。⇒ 改了 `src/` 的 import
  之后,在沙箱里 build 完跑一次 `node dist/src/cli/index.js --help`(命令行入口静态引到 `host/serve.js` →
  `agentRuntime/pi/session.js` → `tools/registry.js` → `tools/conversations.js`,整张图都会加载)。

### 变异脚本台账(2026-12-07 实况 —— 数字来自这一天的真跑,不是转述)

**先更正三处错话。** 批 4 / 5 / 6 各有一句「其余 29 份变异脚本没有补『循环内复原』、没有重跑」。2026-12-07 用同一把尺子
(`.probe/audit-mutation-scripts.py`,**只做语法解析,绝不执行任何脚本**)去量 `2bf7beb` 那一刻的 41 份,事实是:

- 真正**只在 `finally` 里整批复原**的是 **7 份**(`brake-per-entry` / `client-facing` / `model-catalog-overrides` /
  `provider-brake` / `role-models` / `usage-by-model` / `work-batch`),不是 29 份 —— 其余的早就逐条复原;
- 而当时**没人提**的另一件事更要紧:**15 份不是按 Failed Tests 判红的**(`agent-conversations` / `artifact-view` / `batch0` /
  `chat-no-persona` / `dashboard` / `entity-spine` / `members-board` / `projects-page` / `relations` / `stream-cards` /
  `wave0b` / `wave1` / `wave2b` / `wave2d` / `wave2e`)—— 有的数进程退出码,有的看输出里有没有 `failed` 这个词:
  **编译错 / 套件级红(判据根本没被问到)都被算成了「抓住了」**。它们以前报的「N/N 变红」只能读作「进程退非零」。
- 「29」这个数是「41 − 当时动过的 12 份」减出来的,**没有量过**。

**现在的状态(同一条命令核得出)**:41 份 · 锚点全部在位(36 份的清单解析得出,0 条失配)· 只认 Failed Tests **41/41** ·
循环内逐条复原 **41/41** · `__main__` 守卫 41/41。

| 脚本(去掉 `mutation-` 前缀) | 条数 | 结果 | 用时 |
|---|---|---|---|
| `agent-conversations` | 10 | 10/10 变红 | 7s |
| `artifact-view` | 5 | 5/5 变红 | 3s |
| `batch0` | 5 | 5/5 变红 | 3s |
| `bm-cross-project` | 64(另退役 1) | 64/64 变红 | 103s |
| `bm-page` | 45(另退役 18) | 45/45 变红 | 28s |
| `bm-read-faces` | 22(另退役 1) | 22/22 变红 | 22s |
| `brake-per-entry` | 7 | 7/7 变红 | 168s |
| `chat-no-persona` | 5 | 5/5 变红 | 2s |
| `client-facing` | 3 | 3/3 变红 | 2s |
| `conversation-page` | 48(另退役 2) | 48/48 变红 | 31s |
| `conversation-runtime` | 42 | 42/42 变红 | 829s |
| `conversation-store` | 28 | 28/28 变红 | 16s |
| `conversation-stream` | 42 | 42/42 变红 | 28s |
| `conversations` | 46 | 46/46 变红 | 59s |
| `dashboard` | 10 | 10/10 变红 | 5s |
| `deliverable-audience` | 16 | 16/16 变红 | 63s |
| `duties` | 119 | 119/119 变红 | 478s |
| `entity-spine` | 8 | 8/8 变红 | 4s |
| `feishu-deliverables` | 38 | 38/38 变红 | 146s |
| `inspector` | 6 | 6/6 变红 | 5s |
| `interrupt-stop` | 26 | 26/26 变红 | 132s |
| `long-turns` | 51 | 51/51 变红 | 773s |
| `members-board` | 3 | 3/3 变红 | 1s |
| `model-catalog-overrides` | 5 | 5/5 变红 | 5s |
| `multica-borrow` | 14 | 14/14 变红 | 206s |
| `own-kit` | 96 | 96/96 变红 | 1625s |
| `pi-domain` | 3 | 3/3 变红 | 3s |
| `projects-page` | 40 | 40/40 变红 | 22s |
| `provider-brake` | 11(另退役 1) | 11/11 变红 | 204s |
| `relations` | 10 | 10/10 变红 | 5s |
| `role-models` | 9 | 9/9 变红 | 129s |
| `stream-cards` | 8 | 8/8 变红 | 5s |
| `text-budget` | 5 | 5/5 变红 | 3s |
| `usage-by-model` | 4 | 4/4 变红 | 3s |
| `wave0b` | 5 | 5/5 变红 | 3s |
| `wave1` | 7 | 7/7 变红 | 3s |
| `wave2b` | 4 | 4/4 变红 | 3s |
| `wave2d` | 5 | 5/5 变红 | 5s |
| `wave2e` | 2 | 2/2 变红 | 2s |
| `wave5` | 7 | 7/7 变红 | 4s |
| `work-batch` | 2 | 2/2 变红 | 2s |

**合计**:41 份脚本 · 清单 886 条(其中退役 23 条只列不跑)· **实跑 863 条全部变红** · 退出码非零 0 份 · 用时 85 分 40 秒。跑前 / 跑后仓库指纹相同,并与跑之前 `rsync` 出来的副本逐字节相同。

⚠️ **「变红」的口径分两档,读表时要知道**:19 份**点名**是哪条测试必须变红(日志里写「指定测试变红」);
其余 22 份只要求「这条变异的测试文件里出现 Failed Tests」—— 基线是绿的,所以红一定是变异造成的,
但它证明不了「预想的那条判据」咬合了。要往上提,就是把这 22 份逐条补上点名(没有夹带)。
⚠️ **「条数」取各脚本自己打印的总计**:审计脚本只能静态解析出 744 条的清单(`duties` 自报 119、`own-kit` 自报 96 ——
它们的清单里有引用运行期值的条目,静态解析不出来,审计如实列在「解析不了的元素」里)。

**这一轮真跑抓出来的问题(都不是「改测试去迎合」)**:

- **`mutation-provider-brake.py` 自 2026-11-14(双轴化)之后就没跑通过**:11 条里 6 条的锚点停在单轴那一版代码上,
  每次跑都是「原文定位失败」,没人回来看。锚点迁到按条目分桶之后的写法;M3(排空器那道闸)退役 —— 闸已经是
  「按条目查退避」,同一条判据由 `mutation-brake-per-entry.py` 的 M4 / M6 / M7 钉着。
- **两道「超时不算 provider 故障」的守卫没有读者**(M4 / M4b):聊天路径与工作路径各有一份 `!turn.timedOut`,拿掉之后全绿。
  老测试的现场是「**掐掉之后**才到的错」,而那种错自 2026-11-28 起不按故障处置(`if (platformAborted()) return;`)⇒ 守卫根本没被问到。
  真实的现场是「**错在掐掉之前就到、SDK 的重试挂住、看门狗掐掉**」⇒ 夹具加 `hangAfterError`,`provider-brake.test.ts` 补 ⑦ 三条。
  ⚠️ **写测试时先问「这条守卫在哪条路上」** —— 场景差一个时序,断言就是对着空气。
- **「探测成功 ⇒ 清刹车」只断言了「此刻不在刹车」**(M7):冷却碰巧过期也成立。补读退避段数的断言 + 一条工作路径的清零。
- **`mutation-artifact-view.py` M1 对着一条空断言**:哨兵只 grep 源码里有没有某个字符串 ⇒ 改成真的渲染、断言收起态不挂正文。
- **`mutation-wave0b.py` M1 与 `mutation-bm-cross-project.py` R4 点名的测试早已改名** ⇒ 改准。
- **审计脚本自己踩的坑**:第一版用 `runpy` 把脚本当模块加载,`mutation-batch0.py` 当时没有 `__main__` 守卫 ——
  「审计」当场真跑了它的 5 条变异。⇒ **任何人不许把变异脚本 import / runpy 进来**,审计只做语法解析。
- ⚠️ **中途停掉正在跑的变异脚本,会把一条变异留在盘上**:进程被杀不跑 `finally`(2026-12-07 实测:停掉之后
  `runtime/callProject.ts` 里留着 `projectId: null`)。⇒ 要停就等它跑完;停过就用 `diff -rq` 对着沙箱副本核一遍再继续。
  长串一律 `nohup` 脱离工具进程跑(工具自己有超时,到点会杀)。

### 走查怎么走的

沙箱里构建一份 `dist`(`rsync` 进 `/tmp`,**不在仓库里 build**),起两个**一次性实例**:一个数据目录 = 用户库的
`sqlite3 .backup` 副本 + 假 key 的 provider(**零 token**)+ 临时工作根,一个空数据目录(首跑形态);排空器与定时器都拨到 1 小时。
无头 Chrome 经 CDP 操作:16 条地址 × 1440×900,工作项三视图 / 工件展开 / 交付物展开 / 成员展开 / 记忆三段,
加 900×700 与 390×844 两种窄屏、首跑空库。每一步量:文字总量、大块文字、过小的点击目标、输入区在不在视口里、
像密钥的字符串(只数个数)、控制台与失败请求。

- **控制台**:真地址上零错误、零异常;只有 `#/projects?project=<库里没有的>` 一条发 6 个失败请求(见「还没做的」)。
- **像密钥的字符串**:每一页都是 0。
- **输入区**:有输入区的页面在三种尺寸下都在视口里。
- ⚠️ **临时实例要带 `--cwd <临时工作根>`**:数据目录隔离了,工作根没有 —— 副本里的设置仍指着用户真实的工作目录,
  第一次起的时候它就是实际在用的那个(`GET /api/health` 的 `cwd` 看得见)。另外**临时实例够得着用户本机的 `lark-cli` 登录**
  (设置页「飞书」一节显示「已连接」)⇒ 临时实例上**一个回合都不许跑**。

### 走查里当场修的(客观是缺陷,各带回归)

1. **已收口的项目里,「工件」页签与工作项面板仍写「待你验收」并给「验收」按钮** —— 点开是「接受 / 要改」的表单,
   提交必回 409;同一份东西在「交付物」页写的是「未验收 · 项目已收口」。⇒ 裁决态那一行(说什么 / 什么颜色 / 能不能表态)
   收成**一份判据** `web/src/entities/deliverables.ts` 的 `deliverableVerdictOf`,三处都调它;已收口那一档用中性色。
   回归 `tests/web/deliverables-page.test.ts` ④(6 条,含两页 + 工作项面板的接线)。
2. **主按钮没有禁用态**:空输入时「发送」与可点时一样亮。⇒ `globals.css` 的 `.sansheng-button[disabled]`;回归 `tests/web/button-disabled.test.ts`。
3. **设置页改工作目录,回执是假话**:「已保存,下次发消息生效」—— 工作根是宿主启动时取一次的,**要重启服务才换**。
   ⇒ 设置页读 `GET /api/config` 的实际值对账,不一致时回执改口 + 字段底下常显一行「重启前实际在用的是 …」。
   `tests/platform/settings-cwd.test.ts` 钉服务端现状(热切换是另一件事),`tests/web/settings-cwd-restart.test.ts` 钉界面。
4. **项目「记录」段的成本详单**:空态写「没有详单」,而窗口只有 7 天 —— 读起来像「从没花过钱」。⇒ 标题带窗口「成本详单(最近 7 天)」。
5. **工作项面板里一个开发者口吻的悬停**(「按 id 拉 GET /api/artifacts/:id,看正文全文与关联关系」)⇒ 「展开正文与关联」。
6. `@shared` 值导入(见上)。
7. `docs/DOMAIN-MODEL.md` 页面契约表把工作项的缺省视图写成「推进」(实际是**依赖**,IA v4 R-C)⇒ 改准;三份设计文档里
   `routes/*.tsx` 的路径随搬迁改掉。

### 走查结论与提议(**待用户裁决 —— 一条都没动**)

按「离『企业级、专业、高级』有多远」排;每条都是走查时量到的,不是印象。

**A · 违背你自己立的那两条(不要大块文字 / 不要修补感)**

1. **「关于」页是一本说明书**:34 条词汇表、6640 字(全站文字最多的一页),每条还带着代码标识符
   (`notice.record` / `lib/orgState.ts` / `GET /api/…`)。词汇表自己的第 1 条纪律写着「证据不是给读者背的」,
   而 `?` 弹层(`Help.tsx`)同样把判据与来源摆给使用者。**提议**:关于页收成三段短指南(怎么开始 / 四态是什么意思 /
   常见问题),每条 ≤ 3 行;判据与出处回设计文档。
2. **界面里有内部词**:排空器 / 忙闩 / 兜底 / 回合 / 环节 / 「Harness 管理」;同一个状态几种说法 —— 项目状态标签「已结项」
   对文案里的「已收口」(同一屏上并排出现)、工件「已采纳」对甲方裁决「已接受」对文档里的「定稿」、「等你验收」对「待你验收」;
   成员页与记录里**裸露角色 id**(`bm` / `cw` / `pm` / `qa` / `wk`、`business_manager`)。**提议**:立一张界面词表
   (每个概念一个词,`web/src/lib/vocab.ts` 已有先例),哨兵钉住;内部视图保留必要的角色名。
3. **文字多而信息少的页面**:成员页首屏 5601 字;工作项「推进」视图 7417 字、31 个过小的点击目标;知识语料页 7039 字
   (索引运维视角:FTS / 待索引 / 带 markdown 标记的裸 chunk);设置页 3397 字、要滚到约 1900px 才到保存按钮。
   已收口的项目仍显示大段运行态(「此刻 / 在跑 / 待办 / 兜底每 3600s」)。**提议**:成员页每张卡收成三行 + 展开;
   已收口项目把运行态整段收起;语料页改成「来源 + 能搜到什么」;设置页分段 + 底部常驻保存条(有改动才出现)、
   provider 卡默认折成一行。
4. **项目列表在左栏与主区各出现一次**(项目页的左栏就是列表,主区在没选项目时又摆一遍)。

**B · 交互与信息架构**

5. **业务经理页左栏**:实测副本里 10 行中 8 行是同一个已收口项目的**交付对话**;每行常显「归档」;标题被截断;
   悬停预览是原始 markdown。**提议**:交付对话归到项目名下(可折叠),或者从左栏退出 —— 交付对话是交付物的容器,
   项目页「交付物」页签才是它的入口;「归档」进悬停 / 更多菜单。
6. **空态不说下一步**:记忆页「暂无用户画像」不说怎么才会有;项目左栏空态的装饰字「缘起」看起来像一条项目名;
   首跑那一屏(未配置模型)只有一句话一个按钮。**提议**:空态三件套(这是什么 / 为什么现在没有 / 怎么才会有 + 一个动作)。
7. **点击目标小、字小**:分段页签 16px 高、「归档」20px、推进图里 31 个 < 24px 的条;次要文字 10–11px。
   **提议**:定一档最小点击目标与最小字号,写进主题 + 哨兵。
8. **模型写的目标里带 markdown**(`**模块边界**`)在项目概览 / 列表摘要 / 工作项面板三处裸渲染。
9. **供应商出错时**,消息区把原话整段上屏,后面跟一句「已切到备用 provider,请重发一次」—— 如实,但生硬。

**C · 记录在案的后端缺口(改起来不大,但要先定落在哪)**

10. **没挂项目的对话的用量没有读面**(`GET /api/intake/usage` 退役后没有替代,`http.ts` 里记着补法
    `GET /api/conversations/:id/usage`)—— 端点好加,难的是**放在哪一屏**:顶栏那个 Σ 是「本次连接以来」,
    对话页头又不该再长一个数字。要用户先定。
11. **回合级 `error` 事件只带 `projectId`**:同一项目的项目对话 / 交付对话之间分不开(批 4 记过)。
12. **地址点名一个库里没有的项目时,首帧仍发 6 个失败请求**(详情没到就并行取五个分段)。
13. 地址点名一个库里没有的**对话**时,输入区没有先挡(批 4 记过;服务端会拒,不会错投)。

### 还没做的(如实记)

- **文档里的旧词**:`docs/*.md` + `README.md` 里「接待会话」原有 15 处,这一批动了 **9 处现行口吻的**
  (`DESIGN-KNOWLEDGE.md` 的检索边界 ×2、`DESIGN-WORKSPACE.md` 的工作根、`DESIGN-PLATFORM.md` ×4、`README.md` ×2):
  4 处不再提它,5 处改成「当时叫『接待会话』」的点名写法;剩下没动的 7 处都是历史叙述(「这里原先写的是 …」),**保留**。
  `HANDOFF.md` 是冻结的历史文档(8 处),没动。
- 上面「C」的四条;`session → conversation` 改名(要先定名);**真模型冒烟没做也没问**;**活实例没重启**
  (043 / 044 不可逆 —— 重启前先备份库,且要用户点头);提示词单元要点「恢复出厂」才吃到批 5;**master 没推送**。
- **走查的边界**:走的是界面的形态(假 key ⇒ 模型一次都没真回话);评审提议里的数字来自**实测副本**(用户库那一个项目),
  不是多种数据形状下的统计。

### 基线

**3650 passed / 4 failed / 201 test files**(比批 6 多 33 条,逐文件的粗数对得上):
新测试文件 5 个 14 条 —— `retired-terms` 4 · `runtime-imports` 4 · `settings-cwd-restart` 3 · `button-disabled` 2 · `settings-cwd` 1;
既有文件里 +19 —— `deliverables-page` +6(裁决态一份判据)· `bm-cross-project` +4 与 `call-project` +3(缺口 ①)·
`provider-brake` +4(「超时不算 provider 故障」聊天 / 工作路径各一条 + 一条负样本 + 工作路径的清零)· `mcp-solve` +2(缺口 ②)。
4 条红与批 5 相同:3 条 model-catalog(pi-ai 版本漂移)+ `d1-d4-parallel-projects` ③b(全量负载下的偶发,单跑恒绿)。
web 侧文字预算:总量上限 10,887(`text-budget`,每处上调都带日期与理由);模板形态 `title={…}` 的 ratchet 119 → 120
(`annotation-budget` ⑩:成本详单的标题带上了窗口天数)。

## 企业级打磨(2026-12-07 起 · 用户裁决「按照你的企业级 专业化 方式做吧」)

> **用户原话**(对上一节「走查结论与提议」的回复):「可以的,按照你的企业级 专业化 方式做吧」。
> 做法:按上一节的提议逐批做,**一批一个提交、每批带验证**(分支 `feat/enterprise-polish`,从收尾批 `e1c3612` 起);
> 界面用普通话;**不动**活实例、真模型冒烟、`session → conversation` 改名、推送 —— 这四件仍等用户点名。

### P1 · 基础规矩:一个东西只有一个名字 + 字号与点击目标的下线

**根因不是哪一页写错了,是三条没立过的规矩**(走查量到的 1679 处小字、六处「拿状态标签当按钮」、同一个东西三四个名字,
都是它们的后果):

| 规矩 | 落点 | 哨兵 |
|---|---|---|
| **界面说普通话,一个东西只有一个名字** | 规则表 `web/src/lib/vocab.ts` 的 `UI_TERM_RULES`(10 条,每条「该用哪个词 / 不许出现什么」) | `tests/web/ui-vocabulary.test.ts`(16 条) |
| **12px 是屏上最小的字** | `tokens.css` 删掉 micro 11 那一档(定义了却零处引用);149 处行内字号(35 个文件)与 20 处样式表字号改成语义名 | `tests/web/ui-floor.test.ts`(13 条) |
| **24px 是最小的点击目标** | `globals.css` 基线规则 `button, summary, [role="button"] { min-height: var(--button-height-xs) }`;「?」入口 24×24;「点开看细节」的标题 ≥ 24px | 同上(数值**从样式表里读出来比**) |
| **状态标签不是按钮** | `Pill` 只标状态;互斥选项一律走 `Seg`(`components/ui/primitives.tsx`,样式 `.ss-seg`,每一项 28px)—— 六处分段控件已迁 | 同上 ③④ |

**界面词 ↔ 内部名字**(界面 / 服务端出口用左边;文档、注释、日志、代码标识符仍是右边 —— 改的是上屏的字,不是工程词汇):

| 界面 | 内部(别拿去改代码) |
|---|---|
| 结项(同意结项 / 先不结项 / 已结项) | 收口 |
| 已定稿(工件的 `accepted`;**不是**验收的「已接受」) | 已采纳 |
| 待你验收 / 待你回答 / 待你表态 / 待你确认 | 等你验收 / 等你回答 / … |
| 工作项 · 轮(一轮 / 3 轮) | 环节 · 回合 |
| 平台自动派工 / 自动检查 | 排空器 / 忙闩 / 兜底 |
| 角色配置 · 可用工具 · 服务 | harness · 工具面 · 宿主 |
| 业务经理 / 项目经理 / 研究员 / 工程师 / 质检 | `bm` / `pm` / `wk` / `cw` / `qa`、`business_manager` 等标识符 |

- **换词的范围**:界面 38 个文件 206 处;**服务端的出口** 12 个文件 39 处 —— `tools/client.ts`(`ask_client` 的选项与简介)、
  `tools/project.ts`(`project_close` 被同意门拒绝时的文案)、`transport/http.ts`(结项同意端点写进 decision 工件的答复)、
  `runtime/dispatcher.ts`(两句给模型读的)、业务经理 / 项目经理 / 研究员三份提示词单元。
  ⚠️ **这些字符串会原样落到甲方眼前,只改前端等于没改**(decision 工件里原来写着「同意收口」)。
  ⚠️ **活实例的提示词单元要点「恢复出厂」才吃到新词**(与批 5 同一条)。
- **哨兵怎么查**(`ui-vocabulary`):按 TypeScript 语法树抽 JSX 文本与字符串 / 模板(标识符与 `"GET /api/harness"` 这类
  非中文串**不算**句子);跨模块对照四条(状态标签 / 分组名 / 停下来的说法必须是同一个词);**服务端出口**也查
  (业务经理提示词里不许出现「收口」—— 成语「你是收口,不是出口」那一行除外;三处结项文案必须同时有「同意结项」「先不结项」)。
  带仪器自检(注释不算、`ALLOW` 里不许留死条目)。**欠账两条**:`lib/glossary.ts` 与 `features/about/AboutPage.tsx` 暂列在
  `NOT_YET`(关于页重写那一批取消,测试钉着这份清单)。
- **`Seg` 的两种形态**:给 `hrefOf` 是真链接(项目详情的六个分段 —— 每一面有自己的地址),不给是按钮(工作项三视图 /
  记忆三段 / 记录与交付物的筛选)。角标只在非零时渲染(「0」不是信息)。
- **走查前后**(同一份 18 步走查、同一份数据副本):小于 12px 的字 **1679 → 0**(依赖图一页 249 → 0);
  过小的点击目标 403 → 152 —— 余下的是文字链接(「全部项目」「对话」)、左栏项目行、图里的文字、语料块、角色配置页,
  分别归后面几批(业务经理左栏 / 项目页 / 工作项 / 成员 / 语料 / 设置)。
- **变异**:`.probe/mutation-ui-vocabulary.py` 10 条(9 条实测变红 + 1 条负对照全绿)。本批真跑 6 份受影响的脚本
  (`chat-no-persona` 5/5 · `projects-page` 40/40 · `relations` 10/10 · `entity-spine` 8/8 · `bm-cross-project` 64 红 + 1 退役 ·
  `ui-vocabulary`);五份脚本的锚点随改词 / 改页签**随迁**(「随迁锚点,不要删变异」)。其余 36 份这一批**没有重跑**
  (锚点静态核过全部在位)—— 全量重跑放在这一轮的收尾。
- **基线(P1 提交时)**:3679 passed / 4 failed / 203 test files;web 侧 80 文件 1237 条全绿;文字预算总量上限 10,887 → 10,862
  (改词净减 25)→ 11,043(四处分段控件各一个无障碍标签 +24;`lib/vocab.ts` +157 是规则表本身,不上屏)。

### P2 · 读面如实 + 空态 / 错误态:读不到的不说成「没有」,该给动作的给动作

**根因是同一个**:九处读面说的不是此刻的真话 —— 读面与真相之间隔了一层**不跟改的东西**(启动时的快照、写死的占位、
共用的一个错误位、一个布尔判据、拿空态壳装加载的底座)。逐句改文案治不了它,每一处都把判据换成「现算」或「结构化」。
(前七处是走查与读代码量到的;后两处是做完再数、再截图的时候才看见的。)

| 病(走查 / 读代码量到的) | 现在 | 判据 |
|---|---|---|
| **顶栏的模型与供应商是启动快照**:设置里换了模型,顶栏要重启才变 —— 而运行时早就按当前设置解析了(`entryForRole`),两个读面(`GET /api/health` / `GET /api/config`)却回启动时那一份 | 两个读面每次**现算**:`HttpDeps.effective`(宿主传 `entryForRole(null)` + 当前 `personaName`;没接的宿主退回启动那一份);`personaName` / `hasAnyProvider` 同理 | `tests/platform/settings-live.test.ts`(4 条:改名 / 换家之后**顶栏与下一个会话同时换** / 清空 / 就绪帧) |
| **WS 就绪帧带着写死的占位**(`modelId:null / provider:null / cwd:""`)—— 真服务端从没发过真值,却有一条测试喂它 `"m1"/"p1"` 并断言进了 store:**「顶栏从连接帧取模型」这条通道只存在于测试里**(第 3 类静默失败的又一处:检查是绿的,现场是假的) | 就绪帧只剩 `{ type: "ready" }`;连接域(`stores/connection.ts`)删掉这两个字段;那条测试改成钉「连接域只记连上了」 | 同上 ④;`tests/web/app-socket.test.ts` |
| **首启判据是一个布尔**(`!settings \|\| …`):设置还在取、读失败,都闪「未配置 API Key」 | 四态 `loading / unreadable / unconfigured / ready`(`web/src/entities/setup.ts` 的 `setupStateOf`);「读不到」单独一屏、带系统原话与重试;「还没接上模型」一屏、一个「去设置」(`components/settings/SetupScreens.tsx`) | `tests/web/setup-state.test.ts`(12 条) |
| **设置 store 只有一个 `error` 位**:providers 后来读成功,会把 settings 先前的读失败擦掉 | `settingsError` / `providersError` 分开记;`savedRevision` —— 保存之后顶栏那份配置重取 | 同上 |
| **23 处空态**(14 个文件,按语法树数)只说「暂无」;「查询中…」套着空态的壳(把「还在读」说成「没有」);「目录为空(已读到,真没有条目)」是开发者对自己说的话;**没有一处给动作** | 三件套:是什么 / 以后怎么才会有 / 一个动作。能由甲方做点什么的三处给**真链接**(记忆两段、项目列表 →「去对话 / 谈新项目」);工作项整段为空时,项目在进行中才给「去对话」;平台自己会补上的只说「……之后会出现在这里」;加载态走 `.ss-note`;词表多一条「空态的说法」(不说「暂无」) | `tests/web/empty-states.test.ts`(10 条,按语法树扫全部 `<EmptyState>`)+ `ui-vocabulary` |
| **供应商故障 = 等宽错误码 + 一整行**(错误码、JSON 原话、重复的一句挤在一起);甲方通道的错误还带着 `agentId` | 服务端随错误事件给**结构化说明** `ProviderErrorInfo`(`shared/types/platform.ts`:类别 / 状态码 / 重试次数 / 原话 / 换到了哪家 / 下一步),下一步那句由服务端说人话(`host/serve.ts` 的 `broadcastProviderError`,五处出口并成一处);前端 `entities/errorDisplay.ts` 拆成**一句话 / 平台做了什么 / 你该做什么 / 技术细节(折叠)**,抬头说过的事不再重复;甲方通道的错误不再带 `agentId` | `tests/web/error-display.test.ts`(12 条)+ `tests/platform/provider-failure.test.ts` 的正样本 |
| **项目目标是模型写的 markdown**(`**模块边界**`、`- 列表`),三处当纯文本裸渲染 —— 屏上露着 `**` | 概览与工作项面板走全站唯一的 `<Markdown>`;项目列表的一行摘要 `plainTextOfMarkdown` 去记号再截(**只去记号、不改内容**,认不出的写法原样) | `tests/web/goal-markdown.test.ts`(6 条) |
| **读面四态的底座自己在违反上面那条**(数的时候才看见):`<DataState>` 的「加载中」与「读不到」两支在三种外观下都渲染成 `<EmptyState>` —— 文字对了,**虚线框在说「查过了,没有」**(每个读面都从它过,等于全站的加载态都长得像空态) | 底座不再 import 空态壳:加载中一律一行 `.ss-note` 小字;**读不到与读失败走同一种红壳**(四种外观下都是,只是不加「加载失败:」的前缀)—— 红 = 这一快没读到,虚线 = 真的没有,小字 = 还在读 | `empty-states` ⑤(三种状态 × 四种外观)+ `data-state` |
| **「文件系统」读不到时**(走查补的):一句里套三个引号「(这不是「空目录」,是「没读到」)」,服务端原话还带 `**` | 两行:界面说是什么情况(「读不到这个项目的文件夹 —— 有没有文件、有哪些文件,现在都不知道」),服务端(`workspace/scan.ts`)只说哪个文件夹、系统怎么说 | `error-display` ④ + `tests/platform/workspace-scan.test.ts` |

- **走查够不着的新界面要单独截一张图**:18 步走查里看不到错误条与首启两屏(评审实例配着假密钥、又不许发消息)。
  第一版错误条静态预览一出来就量到三处走查没量到的病:抬头与三行字同色同间距(分不出主次)、「已换到备用模型」
  连着出现两行、首启屏的按钮少了基类(`ss-button-primary` 只有上色)⇒ 24px 高的一枚小标签。都改了。
  ⚠️ **布局 / 层次类的判据单测量不了**(前一批只写了「改外壳要在真浏览器里看一眼」):**新组件在真样式表下截过图才算做完。**
  做法(沙箱副本 `/tmp`,不进仓库):一个临时 vitest 文件 `renderToStaticMarkup` 出片段 + 构建出的那份 CSS 拼成一页,
  无头 Chrome 截图。
- **走查前后**(同一份 18 步、同一份数据副本;与 P1 之后比):小字 0 → 0;过小的点击目标 152 → 152(本批没动它们);
  「大块文字」概览 1 → 0、工件关系 1 → 0(目标按 markdown 排开);18 页控制台 0 异常。
  走查里新记下、归后面几批的:概览的小标题贴着上一张卡、「每 3600s 自动检查一次」、记录里服务端通知的
  「派发 / 真回合 / 排空」(P6);工作项面板的裸 `wk_…`(P8);记忆页左栏一个空的「项目」分组(P5)。
- **变异**:`.probe/mutation-p2-read-faces.py` **33 条**(32 条实测变红 + 1 条负对照全绿;L 读面 · S 首启 · E 空态与底座 ·
  R 错误条 · G 目标 markdown)。本批真跑:两轮 —— 走查前 16 份(`p2-read-faces` 25/25 · `wave5` 7/7 · `wave2e` 2 红 + 6 退役 · `text-budget` 5/5 · `chat-no-persona` 5/5 · `bm-page` 45 红 + 2 退役 · `projects-page` 40/40 · `dashboard` 10/10 · `conversation-page` 48 红 + 2 退役 · `inspector` 6/6 · `wave1` 7/7 · `wave0b` 5 红 + 1 退役 · `wave2d` 5/5 · `client-facing` 3/3 · `role-models` 9/9 · `interrupt-stop` 26/26);走查补丁之后 10 份(`p2-read-faces` 33/33 · `text-budget` 5/5 · `entity-spine` 8/8 · `projects-page` 40/40 · `relations` · `feishu-deliverables` 全红 · `interrupt-stop` 26/26 · `wave5` 7/7 · `wave0b` 5 红 + 1 退役)。其余 27 份(含 `conversation-runtime` / `conversations` / `duties` / `multica-borrow` 这些长的)**这一批没有重跑** —— 全量串行重跑放在这一轮的收尾。
  ⚠️ **这一份自己栽过一次**:加了一条变异之后又改了它钉着的那一行,而**那次改完没有重跑审计**就开跑 ——
  真跑到那条才报 `锚点应恰有一处,实得 0`(脚本停在那儿,后面的变异没跑)。事后同一份审计
  (`python3 .probe/audit-mutation-scripts.py`)报 33/33 在位 —— **它查得到,是我没问它**:
  **每改一次源码都要重跑审计再开跑**;脚本中途停了要看清停在哪(上面的运行脚本把退出码记成了管道末尾 `tail` 的 0)。
- **基线(P2 提交时)**:3724 passed / 4 failed / 208 test files;web 侧 84 文件 1277 条全绿;
  文字预算总量上限 11,043 → 11,325(空态说清三件事 + 错误条 / 首启两屏的必需字;`lib/vocab.ts` +24 是规则表本身,不上屏)。

### P3 · 关于页与「?」弹层:给甲方看,没有一个代码标识符

**之前**:词语表每条是「一行话 + 判据落在哪个文件 + 数据来自哪个端点」,`?` 弹层三栏(一句话 / 判据 / 来源);
关于页把 34 条连着 id、文件路径、端点全文铺开,「四态」写的是 `runtime: "unavailable"` 与 `ProjectLiveView`,
已知不实之处带着迁移编号 —— 走查量到一页 **6690 字**,全站文字最多的一页,也是唯一一页没有一句站在甲方角度写的。
这两个文件同时是词表哨兵的两条欠账(`NOT_YET`)与文字预算的两处豁免 —— 三个「以后再说」叠在同一个地方。

| 东西 | 现在 | 判据 |
|---|---|---|
| 词语表 `web/src/lib/glossary.ts`(34 条) | 每条三样:**哪个词**(`term` ≤ 8 字)/ **一句话**(`line` ≤ 24 字)/ **多说一句**(`detail`,只说跟甲方有关的后果),外加它属于哪一页(`area`:对话 / 项目 / 成员 / 记忆 / 设置)。**「判据落在哪、数据从哪来」挪进每条上方的注释** —— 不上屏、不进产物、不过词表,但没有丢 | `tests/web/annotation-budget.test.ts`(有读者 / 长度 / 不空)+ `about-page` |
| `?` 弹层(`components/ui/Help.tsx`) | 三行:哪个词 / 一句话 / 多说一句。「判据」「来源」两栏退场;正文抽成 `HelpBody`(判据测试直接渲染它) | `about-page` 的「?」弹层两条 |
| 关于页(`features/about/AboutPage.tsx`) | **使用指南六段**:怎么开始(三步,真链接)/ 该你表态的四件事(用界面上已有的词,不另造一个「待你结项」)/ 怎么读屏幕(左边就是真样式:小字 / 红字 / 虚线框)/ 词语(按地方分,默认收起)/ 已知限制(按安全 / 花费 / 运转分,默认收起)/ 本机信息(版本 / 模型 / 数据目录 / 工作目录,读 `GET /api/health`) | `tests/web/about-page.test.ts`(21 条:六段顺序 / 真链接 / 两条顺序 / 全页无代码标识符 + 仪器自检 / 逐条渲染 / 无空条目 / 弹层 / 本机信息 / 接线) |
| 已知限制 `KNOWN_GAPS`(11 条) | 普通话的 `what` / `why` + 类别;落点在每条上方的注释里 | 同上 |
| 词表哨兵 | `NOT_YET` **清空** —— 整份 `web/src` 没有一个文件欠账;再加欠账之前先问:它是不是就该按词表改 | `ui-vocabulary` 自检 |
| 文字预算 | **不再豁免**这两个文件(此前「那是出处与判据」不计数 —— 而它们一直整页上屏) | `text-budget` ④ |

- **顺手:读面底座多了一个可选的 `onRetry`**(`components/ui/DataState.tsx`:读失败 / 读不到时给「重试」;不给就没有)——
  入口只长在底座,读面不许为了一个重试按钮自己手写一遍四态链(`tests/web/empty-states.test.ts`)。
- **撞上两条既有 ratchet,都是对的**:① 本机信息的状态第一版自己写了一套「加载 / 出错 / 就绪」⇒「四个状态字面量只在
  `ui/DataState.tsx` 里出现」当场变红 ⇒ 改用 `RemoteState` + `<DataState>`;② 改完底座组件之后**这次重跑了审计** ——
  `p2-read-faces` 两条锚点失配是审计报出来的,不是真跑中途停下来的(P2 那条教训起作用了)。
- **走查**:关于页可见字数 **6690 → 665**(默认收起;词语与限制全部展开是 2842);「大块文字」0;小字 0;控制台 0 异常。
  过小的点击目标 3(三条文字链接:「去设置 / 去对话 / 全部项目」)—— 归文字链接那一刀(P5 / P6)。
  记下归后面几批的:`<details>` 展开之后摘要行还写着「展开…」(全站 `<Disclosure>` 的通病,收尾那批统一改);
  ~~角色配置页的「集合文件 / ceiling / 提示词单元」(P7)~~(已在 P7b 清完)。
- **变异**:`.probe/mutation-p3-about.py` **12 条**(11 条实测变红 + 1 条负对照全绿)。本批真跑 9 份:`p3-about` 12/12 ·
  `wave2b` 4/4(三条锚点随迁到关于页开头 / 概览的短标 / 顶栏的 `?` 悬停)· `wave2d` 5/5(两条锚点随迁移到新字段)·
  `wave0b` 5 红 + 1 退役 · `p2-read-faces` 33/33(两条锚点随迁)· `text-budget` 5/5 · `ui-vocabulary` 9 红 + 1 负对照 ·
  `projects-page` · `feishu-deliverables` 全红。串行运行脚本从这一批起记**脚本自己的退出码**(P2 那次记的是 `tail` 的 0)。
- **基线(P3 提交时)**:3734 passed / 4 failed / 208 test files(比 P2 多 10 条,全在既有文件里:
  `about-page` +9(12 → 21)、`empty-states` +1;`annotation-budget` 换了一条,条数不变);web 侧 84 文件 1287 条全绿;
  文字预算总量上限 11,325 → 13,683(**上屏的字没有变多,是开始计数了**:`lib/glossary.ts` 1,965 与关于页 382 此前豁免)。
- **顺带更正一个数**:顶部那条里 P2 写的「比收尾批多 +45 条」是错的 —— 它自己列的八项相加就是 74。
  这一次的数不是心算:收尾批 / P2 / P3 三棵树各跑一遍 JSON reporter,**按「每个文件里共有几条」逐文件比**
  (比共有条数而不是通过条数 —— 偶发红不进这个差;命令:`git worktree add --detach /tmp/x <提交>` +
  `npx vitest --run --reporter=json --outputFile=…`,临时树用完 `git worktree remove`)。
  ⚠️ 顺手看到的一条:**三棵树同时跑**(机器满载)时,`provider-brake` ③④⑤ 与 `busy-latch-granularity` ① 也会红 ——
  与 d1-d4 ③b 同类(计时判据,单跑 41/41 绿)。**别并行跑多份全量来比数**,串行跑。

### P4 · 设置页:一屏只面对一段、没保存的修改不许静默丢失、标签说普通话

**之前**(走查 + 读代码量到的):一整页五张卡摊开(各角色用哪个模型 / 职责 / 飞书 / 全局 / 危险区),
每一条模型服务是一张六格表单,标签是 Provider / Model / API Key / Base URL,思考档显示取值名(off / minimal / …),
只有一条的时候「各角色用哪个模型」仍摆着五行一样的下拉;「保存」**永远亮着**(没改过也能保存);
改到一半点左栏去别的页,改的东西**静默消失**(组件一卸载就没了,屏上没有任何异常);
表单直接绑 store,飞书开关一拨,改到一半的模型被冲掉;新建一条、勾它做默认、保存 ⇒ 默认其实落回第一条
(新条目没有 id,服务端按第一条补);保存失败只说「保存失败」;「重置」紧挨着保存,清单里写着 schema / API key /
提示词单元;**改工作目录点一下保存 ⇒ 五个角色正在跑的活当场被打断**(`PUT /api/settings` 硬丢全部常驻会话)。

| 东西 | 现在 | 判据(`tests/web/settings-page.test.ts`,38 条) |
|---|---|---|
| 分段 | 四段在地址里(`#/settings?section=models \| duties \| feishu \| general`;缺省是模型,不写进地址),真链接。外壳 `SettingsPanel.tsx`(351 行)只管「哪一段 + 保存条 + 守卫」,正文各归各的文件 | 「分段在地址里」 |
| 一条模型服务 | **一行一条**:默认(真单选)· 名字 · 供应商 · 模型 · 上下文长度 · 思考档;点开才编辑(名字 / 供应商 / 模型 / 思考深度 / 密钥 / 接口地址);「删除这一条」只在展开的那条里;「按角色指定」**两条以上才出现**;目录里没有的供应商 / 模型在下拉里如实列成「xxx(目录里没有)」 | 「模型服务一条一行」「按角色指定」「模型整段(真渲染)」 |
| 改没改过 | **比出来的**:草稿与「自己保存过的那一份」逐项比(`settingsForm.ts` 的 `isDirty`;飞书那一节不在表单里;指向已删条目 / 不认识的角色的映射,两边同一种写法 ⇒ 不算改) | 「改没改过是比出来的」 |
| 保存条 | 没改过**不渲染**;改过 = 一句话 + 放弃修改 + 保存;不能保存的原因写在条上、保存是灰的(`formProblem` 的五句普通话);被拦下那一款 = 「刚才没有跳转」+ 继续编辑 / 放弃修改并离开;保存失败带服务端原话 | 「保存条」 |
| 离开守卫 | `app/leaveGuard.ts`(模块级,**不进 React** —— 导航可能发生在渲染之外);路由三处(`navigate` / `setParam` / `hashchange`)先问它;拦下之后 `hashchange` 把地址改回去(`locRef` 随每一次地址变化更新);关标签页 / 刷新只有浏览器那一道能问(`beforeunload`);**只在改过之后登记**(P7b 收进 `useLeaveGuard` 钩子,保存条挪到 `components/ui/SaveBar.tsx`,三个编辑面共用) | 「离开守卫真的接在导航上」 |
| 新条目的 id | 浏览器发(`prov_` + 8 位十六进制,与服务端 `genProviderId()` 同形)⇒ 「设为默认」对新建的那一条真的生效;删掉默认那条 ⇒ 默认落到剩下的第一条 | 「新建条目由浏览器发 id」 |
| 表单的基准 | `baseRef`:只在**自己保存成功**与**放弃修改**时换 —— 飞书开关一拨不会冲掉改到一半的模型;保存时飞书那一份原样带回(带丢了,一次保存就把飞书的设置清回默认) | 「表单的基准与读面」 |
| 模型目录读面 | 由这一页自己拉(`providersLoaded`:读到 / 读不到都算「查过了」);`remoteListOf` —— 首帧的空目录是「还没查到」;读失败 = 「读不到模型目录:<原话>」+ 重试 | 同上 + `tests/web/setup-state.test.ts` |
| 词 | 供应商 / 模型 / 思考深度 / 密钥 / 接口地址 / 名字 / 默认 / 按角色指定;思考档 关闭 / 最低 / 低 / 中 / 高(`THINKING_LABEL`,闭集逐项对齐);三条新词进词表(模型服务 / 思考深度 / 重置) | 「没有一个英文标签」(带仪器自检) |
| 重置 | 搬到「通用」最末尾(不与保存挨着):一句核心 + 默认收起的清单(与 `host/reset.ts` 逐项对齐,普通话重写)+ 确认语写着「找不回来」;清完真的刷新 | 同上末条 + `tests/web/settings-cwd-restart.test.ts` |
| 保存不打断在跑的活 | `reapplySettings` 的「全部丢掉」改成 `disposeAllSessionsDeferred`:正在跑的会话进 `deferredDisposes`,收尾时才丢(与按角色换模型那条路同一个机制) | `tests/platform/settings-save-inflight.test.ts`(3 条:回合进行中换工作目录 ⇒ 没被打断、仍在登记表里 / 收尾之后才丢 / 原样保存一个都不丢) |
| 主按钮的几何 | `.sansheng-button-primary` **自己带齐**内边距 / 边框 / 字号(此前只管颜色,调用点各自用行内样式补 —— 漏补的那一处就是走查量到的 26×24、字贴着边的「保存」) | `tests/web/ui-floor.test.ts`(+1) |

- **第一版走查照出来、当场修掉的四处**:① 拆分时把旧面板里唯一那处 `loadProviders()` 一起拆没了,下拉里只剩裸 id;
  读面也从 `remoteOf` 换成 `remoteListOf`(列表的首帧空目录是「还没查到」);② 保存条的按钮换行、文字被截断
  (`.ss-savebar-text` 可伸缩、按钮不伸缩);③ 上面那枚 26×24 的主按钮;④ 目录里没有的供应商在下拉里显示成
  「选择供应商」,而值其实还在 ⇒ 如实列成「xxx(目录里没有)」。
- **提交前复查自己的 diff 又改了一处**:守卫在浏览器「后退」那条路上原先用 `replaceState` 把地址改回去 ——
  后退落到的那个条目被**改写成当前页的地址**,每按一次后退就吃掉一条历史条目(按几下,之前去过的页就都回不去了)。
  换成 `pushState`(压一条新的,原有条目一个不动);真浏览器里验过(`hashguard.mjs`):改到一半手改地址 ⇒ 被拦下、
  地址回到本页、保存条变「刚才没有跳转」;按一次后退 ⇒ 仍停在设置页,历史长度 2 → 4、再按不累积;
  点「放弃修改并离开」⇒ 真的去了刚才要去的页,保存条消失。
- **写测试时又照出一处**:模型目录**读失败**那一支只有服务端原话(「500」)+ 重试,没有一个字说是什么没读到 ⇒
  前缀「读不到模型目录」(与「读不到用量」「对话内容读不到」同一个说法)。
- **判据先加强、再变异**(漏网是判据弱,不是变异弱):写变异之前先补了 **11 处没有判据的地方** ——
  发给服务端的那一份要带着新密钥;整段真渲染(空态 / 一条 / 两条);目录还在读与读失败的样子;
  列表上的删除走 `withoutDraft`;保存成功换基准;被拦下之后「先存再走」「放弃并离开」真的走;
  飞书那一份原样带回;清完真的刷新;`locRef` 随地址变化更新;读失败要留下原因;
  目录由这一页自己拉(进页面一次 + 点重试一次)。
- **走查**(评审实例,同一份数据副本):设置页可见字数原先整页 342 → 模型 113 / 职责 39 / 飞书 121 / 通用 138
  (一屏只面对一段;四段合计 411,多出的 69 里 40 是每段各带一遍的页头与分段名);保存条
  「改过 → 点左栏被拦下 → 放弃修改 → 保存 + 回执、左上角的名字当场换」端到端走通;900×760 不挤;
  同一份 18 步走查里其余 16 页的数字与 P2 末**一个没变**,控制台 0 异常。
- **变异**:`.probe/mutation-p4-settings.py` **56 条**(55 条实测变红 + 1 条负对照全绿)。
  本批真跑 15 份(`own-kit` 只跑 H4 这一条):`own-kit` H4 1/1 · `p4-settings` 56/56 · `duties` 119/119 · `wave5` 7/7 · `p2-read-faces` 33/33 · `p3-about` 12/12 · `wave2d` 5/5 · `wave1` 7/7 · `projects-page` 40/40 · `wave0b` 5 红 + 1 退役 · `conversation-page` 48 红 + 2 退役 · `bm-page` 45 红 + 18 退役 · `text-budget` 5/5 · `ui-vocabulary` 9 红 + 1 负对照 · `role-models` 9/9。其余 30 份(锚点落在 `serve.ts` 等处的长脚本)**这一批没有重跑** —— 全量串行重跑放在这一轮的收尾。两条旧锚点**随迁**(`own-kit` H4 —— `disposeAllSessionsDeferred` 里多了一行同形的
  `if (inflight.has(key)) {`,锚点带上它前一行;`p2-read-faces` S3 —— 那一行多了 `providersLoaded: true`),
  都是**静态审计报出来的**,不是真跑中途停下来的。
  ⚠️ 第一轮 G1(`saveReceipt` 的判据取反)没红 —— **不是判据弱,是脚本点错了测试**(点名表里漏了它,
  默认指到了设置页测试);点名表补上之后 当场变红(脚本 **56 条** = 55 条实测变红 + 1 条负对照全绿)。
- **基线(P4 提交时)**:3777 passed / 4 failed / 210 test files(比 P3 多 2 个文件 +43 条,逐文件比:新文件 `settings-page` 38 · `settings-save-inflight` 3;既有 `settings-cwd-restart` 3 → 4、`ui-floor` 13 → 14);web 侧 85 文件 1327 条全绿;文字预算总量上限 13,683 → 13,995(设置页 424 → 612:`Provider / Model / API Key` 这些英文标签换成中文才计入;`lib/glossary.ts` +124 是三条新词)

### P5 · 业务经理左栏:交付对话折成一组、行尾动作只在悬停时出现、读面如实

**之前**(走查量到的,同一份数据副本):左栏 10 行里 7 行是平台替每份交付物开的交付对话 —— 标题相近、第二行一模一样,
你与三生的对话被它自己的交付淹没;每一行常显一枚「归档」文字按钮(看着像状态标签,又是全栏最小的点击目标之一);
刷新时整栏换成虚线框的「加载中」(把「还在读」画成「真的没有」),读失败时手上那一份整栏消失;项目左栏空态上有一个
「缘起」的装饰头(它不说明任何事);全站文字链接 16px 高、设置页的单选 16×16、对话输入框 22px。

| 东西 | 现在 | 判据 |
|---|---|---|
| 交付对话折成一组 | 同一个项目**两条以上**的交付对话折成一行「交付 · 项目名 N」(判据 `entities/conversations.ts` 的 `railGroupsOf` / `foldDeliveries`:时间组与组内顺序同 `groupConversations`,只多一步;位置与时刻 = 其中最新那条;只有一条不折;**已归档的组不折**)。默认收起;**打开的对话在里面才自动展开**(手动开合过的以手动为准);组里每一行仍是一条对话(缩进、能归档) | `tests/web/conversations-entity.test.ts`(+4)· `tests/web/conversation-rail.test.ts`(+6) |
| 「等你 N」与未读点 | 「等你」是项目的事:**整组只在组头标一次**(收起与展开都是);未读点组头一个(里面有几条没看),没看的那一行各标各的(说的是「哪一条没看」) | `conversation-rail`「组展开着的时候」(变异 C3 钉着) |
| 行尾动作 | 「归档 / 取回」够 24px 高,**只在悬停或聚焦那一行时出现**(触屏没有悬停 ⇒ 常显) | `tests/web/ui-floor.test.ts` |
| 第二行 | 项目对话只标「项目」(标题本来就是项目名,不再写一遍);没折起来的交付对话标「交付 · 项目名」;折在组里的只剩时间(组名说过) | `conversation-rail`「单独一条交付对话」 |
| 左栏共用的读面 | `components/shell/RailReadState.tsx`:没查过 ⇒ 什么都不说;还在读、手上是空的 ⇒ 一行小字;**读失败、手上有上一次那一份 ⇒ 那一份照常显示,顶上说一句读不到**(列表是导航,不该因为一次刷新失败消失);读失败、手上是空的 ⇒ 只说读不到;查过了、确实空 ⇒ 空态。红壳与「重试」仍只有底座一处 | `conversation-rail` · `tests/web/project-rail.test.ts`(新,12 条) |
| 项目左栏 | 行与对话历史共用一套样式(`.ss-rail-*`);按同一条约定拆成**取数 + 渲染**两半(`HistoryRail` / `ProjectListView`)—— 此前它的「读不到 ≠ 没有」只有源码哨兵,没有一条渲染测试;「缘起」删了 | `project-rail` · `tests/web/bm-page.test.ts` |
| 文字链接的点击区域 | `a.ss-link` 上下各垫 4px、负外边距抵掉(行高不变)⇒ ≥ 24px;只垫 `<a>`(`button.ss-link` 走按钮的基线规则) | `ui-floor` |
| 「默认」的单选 | 自己画(`.ss-entry-radio`):可点的地方 24×24,圈 16px | 同上 |
| 输入框的高度 | 对话输入框 22 → 24;底线多一条:**全站 `<textarea>` 行内写死的最低高度 / 高度不低于 24**(按语法树扫,带仪器自检) | 同上(14 → 18) |

- **复查自己的代码照出两个真缺陷(都在写变异之前)**:① 交付组**展开**后,组里每一行也各标一遍「等你 N」—— 注释写着
  「整组只标一次」,代码没做到,而当时的测试只摆了收起态(收起态只有组头在屏上,「一次」是天然的)。修法不是补一个
  条件:在列的 / 已归档的 / 折在组里的三处行原先各写一遍 `isActive` / 归档方向 / `waiting`,收成**同一个 `rowOf`**
  (三样各只有一处判据),未读点与「等你」各收成一个小部件。② 项目左栏第一次读的时候**一个字都不说** ——
  新写的渲染测试当场抓到:「查过了」只认了「取到过」,漏了「正在读」(对话历史那一半没漏)。
- **变异第一轮有 4 条没按点名变红,全是脚本写错,不是判据弱**:E2 点错了用例(实体那条用的是三条交付,阈值抬到 3
  它照样折;该红的是恰好两条的那条);D2 改的那一处对结果没有影响(行是回调按 `props.rows` 画的,只换 state 的
  入参屏幕不变)⇒ 换成真正让旧行消失的那一句;`conversation-page` 的 R9b / R10 点名还是旧测试名(P5 改过)。
  改完两份补跑全过。
- **走查**(评审实例,同一份数据副本):左栏 **10 行 → 4 行**(一组里 7 条交付);过小的点击目标 **155 → 67**
  (关于页 3 → 0、设置页 1 → 0、对话页 1 → 0;余下的:项目详情页头的「全部项目」「对话」七页各 2 个、项目列表行尾
  「对话」1 个 → P6;推进图 27、语料 11、角色配置 12 → 后面几批);交付组展开 / 归档开关(28px)与悬停出现的「取回」
  (36×24)/ 新库两份左栏的空态(「还没有对话」「还没有项目」)/ 关于页文字链接 24px 高 / 900px 下输入区在视口里,
  逐张量过;18 页控制台 0 异常。
  ⚠️ 数据副本里没有已归档的对话:归档那一支是**在临时副本上用 SQL 归档了一条对话**才走到的(只动临时副本;走完改回)。
  P2 记下的「记忆页左栏一个空的项目分组」复核**已不存在**(左栏在记忆页只有导航)。
- **变异**:`.probe/mutation-p5-rail.py` **42 条**(40 条实测变红 + 2 条负对照全绿;E 折叠 · C 交付组 · D 共用读面 ·
  H 项目左栏 · X 样式 · Z 输入框)。本批真跑 10 份:`p5-rail` 42/42 · `conversation-page` 46 红 + 2 退役 ·
  `bm-page` 45 红 + 18 退役 · `projects-page` 40/40 · `interrupt-stop` 26/26 · `chat-no-persona` 5/5 ·
  `text-budget` 5/5 · `feishu-deliverables` 38/38 · `p4-settings` 56/56 · `duties` 119/119。**18 个锚点随迁**
  (七份脚本:三处行收成一个 `rowOf`、两个徽标各收成一个小部件、读面搬进 `RailReadState`、项目左栏拆成两半之后
  缩进变了 —— `conversation-page` 11 · `bm-page` 2 · `interrupt-stop` 1 · `projects-page` 1 · `duties` 1 ·
  `feishu-deliverables` 1 · `text-budget` 1),全部是**静态审计报出来的**,不是真跑中途停下来的。
  其余 36 份这一批没有重跑 —— 全量串行重跑放在这一轮的收尾。
- **基线(P5 提交时)**:3803 passed / 4 failed / 211 test files(比 P4 多 1 个文件 +26 条,逐文件比见顶部那条);
  web 侧 86 文件 1353 条全绿;文字预算总量上限 13,995 → 13,999(`ConversationRail` 121 → 121 —— 新说法的字与省掉的
  重复正好抵平;新文件 `RailReadState` 9;`HistoryRail` 42 → 37)。
  记下归后面几批的:`.sansheng-button` 这个类上有 **23 处行内内边距、7 种不同的值**(与 P4 修过的主按钮是同一个病),
  以及它挂在 `<a>` 上时没有 24px 的下限(基线规则只管 `button`)→ 项目页之后单开一批。

### P6 · 项目页:列表只画一遍、页头是位置行、已结项只说成果、说的是普通话

**之前**(走查量到的,同一份数据副本):项目列表屏(`#/projects`,没点开任何项目)**左右各一份**项目列表 ——
左栏一列、主区一列;详情页头的「全部项目」17px 高,「对话」挂在 `<a>` 上 22px(底线规则只管 `button`);
页头下面右浮一行统计(状态 / 内部提问 / 变更 / 成员)—— 状态页头已经写着,另外三个数「记录」「成员」分段各自带着
(同一个数两处说,还多两次请求);**已结项的项目**概览仍是一排 0(没做完 0 / 阻塞 0 / 待答 0 / 待验收 0)加一句
「此刻没有等你动作的事」,成本写着「今天 0 / 最近 7 天 0」;状态那几档是开发者对自己说的话 ——
「会被接回 / 不会自愈」「未终态工作项 1」「可执行待办 0 条」「每 3600s 自动检查一次」「到对话页右栏「待答」回答」
(那个右栏 2026-11-20 就删了)、「成员页「预算用尽」那几条」;最要紧那张卡的判据句直接印库里的取值
(`状态 open/acknowledged · 严重度 high/critical`);记录卡的悬停里是库里的编号与英文枚举,首行
「N 次派发 · 其中 M 个真回合」常显;「文件系统 / 孤儿文件 / 正文索引行 / 库里有盘上无」;类名「停止推进 / 合规告警」。

| 东西 | 现在 | 判据 |
|---|---|---|
| 项目列表屏 | 左栏**只留导航**;点开了某个项目(`?project=` 非空)才在左栏挂项目列表(`app/Sidebar.tsx` 的 `withRail`)—— 列表只在主区画一遍 | `tests/web/bm-page.test.ts`(Sidebar 那条) |
| 详情页头 | 「项目 › 名称」:前一节是回列表的真链接(`.ss-crumb`,上下各垫 4px、负外边距抵掉);「对话」挂 `.sansheng-button` 这个类,**这个类自己带 `min-height: var(--button-height-xs)`**(挂在 `<a>` 上也够 24);列表行尾的「对话」是 `a.ss-link` | `tests/web/projects-page.test.ts` · `tests/web/ui-floor.test.ts` |
| 已结项的概览 | 四张**成果卡**(交付物 / 已验收 / 工件 / 工作项);「最要紧的一件事」不出;运行态那一份不取;成本只说全历史 | `tests/web/project-dashboard.test.ts`「概览出哪一组卡片」「已结项的项目」 |
| 成果的数从哪来 | 交付物 / 已验收**只认交付物清单的读面**(`GET /api/projects/:id/deliverables` 的 `counts.total` / `accepted` / `internal` —— 与「交付物」分段的「全部 N」是同一份);工件 / 工作项读 `detail.counts`;读不到 ⇒ 那一格如实说「读不到」 | 同上 |
| 「还没读到」≠「读不到」 | 运行态**等详情读到才取**(结没结项读的是详情;否则已结项的项目也会在第一帧打一次 `/live`);第一次读在路上时「最要紧」那张卡不出、记录里那一行说「此刻的状态加载中…」;已结项的项目在交付物清单读到之前不出卡 | `project-dashboard`「还没读到」不是「读不到」 |
| 停下过的记录(已结项) | 按**历史**看:这条之后又做过 ⇒「已经接着做了」,没有 ⇒「已结项」;不读运行态、不说「读不到」(判据层 `StopStateInput.finished`) | `tests/web/org-state.test.ts`「已结项的项目」 |
| 普通话 | 状态几档全部重写(见下表);时长带单位(`lib/duration.ts`:`3600s` →「1 小时」);指路到业务经理页 | `org-state`(24 条,含一条**扫全部档位**的行话哨兵)· `tests/web/ui-vocabulary.test.ts` |
| 最要紧那张卡 | 判据句不印库里的取值(「还没处理,标成了「致命」」);「正在做」那一档指到成员页(谁在干、干到哪) | `project-dashboard`「每一档的话都是普通话」 |
| 平台记录 | 「自动派工停过」「漏了工作记录」两类的正文收进**「技术细节」**(默认折叠,全文仍在 DOM 里);其他通知首行常显、长文可展开;悬停里不再放库里的编号与英文枚举(卡片带 `data-notice-id` 等,查的时候认得出);类名改说普通话(`lib/platformNotices.ts` 的 `platformNoticeLabel`:自动派工停过 / 漏了工作记录 / 平台通知 —— **分类前缀一字没动**) | `project-dashboard`「平台记录的正文」· `tests/web/platform-notices.test.ts` |
| 项目文件夹 | 「文件系统」→「项目文件夹」;孤儿文件 →「没登记的文件」、正文索引行 →「已登记正文位置」、库里有盘上无 →「登记过、但文件夹里找不到的」 | `tests/web/error-display.test.ts` |
| 右浮统计 | 删(−28 字,少两次请求) | `project-dashboard` |
| 段与段的距离 | 概览用 `.ss-stack`(16px)—— 此前分区标题贴着上一张卡的下沿 | 同上 · `ui-floor` |

`lib/orgState.ts` 里一条「停下过」的记录此刻是哪一档(左 = 之前,右 = 现在):

| 之前 | 现在 |
|---|---|
| 正在接回 / 已接回 | 正在接着做 / 已经接着做了 |
| 会被接回 | 会自己接着做(「还有 N 件活等着做;平台每 1 小时自动检查一次」) |
| 在等你 | 在等你(「眼下没有能自己开工的活,但有 N 个问题待你回答」→「到业务经理页回答」) |
| 不会自愈 | 停住了,需要你看(「有 N 件活试了几次都没推进,平台不再自动重试」) |
| 读不到运行态 | 此刻的状态读不到 |
| 停着且没有下一步 | 停着,没有下一步(「还有 N 件活没做完,但没有一件能开工」) |

- **走查照出四处,都在第一遍验证之后、提交之前**(评审实例上的数据副本只有一个项目、而且是已结项的 ——
  已结项那一面是头一回被真的看到):
  ① **交付物 0**:第一版拿详情里「有过裁决的 + 还没验收的」当交付物数,一个交付过 7 份的已结项项目显示
  「交付物 0」(定稿了却没交出去的、结项时没来得及验收的都不在那两份清单里)⇒ 改成只认交付物清单的读面。
  ② **第一帧的 `/live`**:`finished` 在详情读到之前恒假 ⇒ 已结项的项目照样打一次 ⇒ 等详情读到再取;顺带发现
  「最要紧」那张卡与「此刻」那一行在第一次读的路上说的是「读不到」(事实是「还没读到」)⇒ 那一小会儿不下判断。
  ③ **已结项项目的停下记录**:不取运行态之后会落到「此刻的状态读不到 —— 刷新页面再看一次」⇒ 判据层加 `finished`。
  ④ 成本对已结项项目仍出「今天 / 最近 7 天」两列 0 ⇒ 只说全历史。
- **变异两轮才齐**:`.probe/mutation-p6-projects.py` 第一轮 O3 漏网 —— 哨兵只钉了函数名
  `isProjectFinished(detail.status)`,而页面上另有一处也调它(待你回答那一段)⇒ 哨兵改成钉**定义的那一行**;
  第二轮 O2 点名了一条并不断言那行的测试 ⇒ 收窄点名(O2b / O7 / O8 盯着其余几处)。最终 **58 条**
  (56 条实测变红 + 2 条负对照全绿;S 左栏 · H 页头 · X 样式 · O 概览 · D 卡片 · F 取数 · R 记录 · G 组织状态 ·
  N 通知类名 · C 成本)。本批真跑 **20 份**(第一遍 20 份;改完哨兵之后其中 14 份又跑了一遍):
  `p6-projects` 58/58(修完之后)· `dashboard` · `conversation-page` · `projects-page` 40/40 · `entity-spine` ·
  `p2-read-faces` · `relations` · `wave2b` · `wave0b` · `wave2d` · `text-budget` · `bm-page` · `ui-vocabulary` ·
  `p3-about` 12 · `p4-settings` 56/56 · `p5-rail` 42/42 · `chat-no-persona` 5/5 · `interrupt-stop` 26/26 ·
  `duties` 119/119 · `feishu-deliverables` 38/38。**3 个锚点随迁**(`dashboard` 的 M7 / M9 —— 计数搬进判据层;
  `conversation-page` 的 G3 —— 卡片换成了 `overviewCardsOf`),静态审计报出来的。其余 27 份这一批没有重跑 ——
  全量串行重跑放在这一轮的收尾。
- **走查**(评审实例,同一份数据副本):过小的点击目标 **67 → 48**(项目列表行尾 1 个、七个项目页页头各 2 个清零;
  余下推进图 25 → P8、语料 11 → P9、角色配置 12 → P7);概览可见字 415 → 326、记录 642 → 440;18 页控制台 0 异常。
  逐项量过:列表屏左栏 0 行项目、行尾「对话」32×32、「项目 ›」32×32、页头「对话」52×30(行内内边距已去)、
  已结项概览 交付物 7 / 已验收 0 / 工件 25 / 工作项 7、`/live` 请求 0 次、记录里没有「此刻」那一行、
  卡片「自动派工停过 · 已经接着做了」+ 折叠的「技术细节」、900px 下页头一行。
  ⚠️ **进行中那一面走不到** —— 副本里只有已结项的项目:是**在临时副本上把它改成进行中**才走到的(只动临时副本;
  走完改回并重启了评审实例):六张计数卡、「有 7 份交付物待你验收 / 要你动作 —— 在「交付物」里验收」、
  运行态 1 次请求 / 交付物清单 0 次 / 内部提问 0 次 / 变更 0 次。
  ⚠️ 上一节把「兜底」记成「概览页上待查」:它是那个项目目标里**甲方自己的字**,不是界面。
- **基线(P6 提交时)**:3834 passed / 4 failed / 211 test files(比 P5 多 31 条,逐文件比见顶部那条);web 侧 86 文件
  1384 条全绿;文字预算总量上限 13,999 → 13,990(逐文件:`ProjectOverview` 74 → 46、`ProjectRecords` 485 → 478、
  `dashboard` 369 → 373、`orgState` 343 → 350、`Cost` 122 → 121、`platformNotices` 22 → 26、`AboutPage` 382 → 388、
  新文件 `duration` 6);悬停条数上限 112 → 111。
  记下归后面几批的:`.sansheng-button` 这一类上**还有 28 处自己写行内内边距**(8 种值,含主按钮;上一节记的 23
  是不含主按钮的数)→ 下一批;成本详单在已结项项目上仍写「最近 7 天」;**服务端写下的通知正文**仍是
  「N 次派发 · 其中 M 个真回合」(现在默认收在「技术细节」里;改措词在 P10);成员页仍说「叫醒 / 预算用尽 / 未终态」(P7,
  与这一批同一套说法);「待收货」这个状态名与「待你验收」是两个词 —— 它在业务经理提示词与服务端的拒绝理由里
  也用着,改名要动提示词,**留给用户裁决**。

### 按钮只有两档,几何由档位给(2026-12-08 · P6 之后、P7 之前)

P6 末尾记的是「`.sansheng-button` 上还有 28 处自己写行内内边距」。量下来不止内边距:**全部可点元素上 51 处行内几何**
(内边距 / 字号 / 高度 / 最小宽度),同一个按钮类在屏幕上有 24 / 26 / 30 三种高度;主按钮靠调用点补几何才成个按钮;
勾选框是原生 13×13;单行输入框 26px,比同一行的按钮矮 2px(评审实例上量到);左栏「新对话」按下不放的样子写在行内;
代码服务的文件树缩进写在行内;**工件图的节点引用了两个从没定义过的变量**(`--panel` / `--line`)⇒ 25 个节点在画布上
只有字,没有底也没有边 —— 任何检查都没红。

**规矩**(值在 `styles/globals.css` 按钮那一段的注释里,一处):

| | 常规 | 紧凑 |
|---|---|---|
| 类 | `.sansheng-button` | 底类 + `sansheng-button-sm` |
| 高 | 28px(`--button-height-sm`) | 24px(`--button-height-xs`) |

颜色是与底类**同挂**的修饰类(单挂一个什么都不生效):主按钮 `sansheng-button-primary`、危险动作 `sansheng-button-danger`、
清单里的行 `sansheng-button-quiet`;按下不放只有一种画法 `data-active`。**调用点不再写行内几何**,也不挂改几何的工具类。

**判据**(`tests/web/ui-floor.test.ts`,19 → **31** 条;⑤⑥ 两条底线是新的):
⑤ 可点元素(`<button>` / `<a>` / `<summary>` / `role=button`)与挂按钮类的元素**行内样式里没有几何** —— 判据按
**语法树**查(行内对象 / 同文件里的样式常量 / 展开与条件 / 动态类名里的几何都读得出来;画布上的节点、颜色与布局不算),
带「仪器读到了东西」的正样本(读不到文件也会全绿 —— 那是假通过);
⑥ 没有回退值的 `var(--x)` 在样式表或组件里一定有人定义(行内写进去的运行期变量也算),带「没定义的会被抓到」的自检。
其余:两档的数值**从样式表里读出来比**;挂在 `<a>` 上的按钮也够 24;勾选框可点的地方 24×24(全仓库挂 `ss-entry-check`);
单行输入框与常规档同高(筛选表单量到矮 1px 的那一处也在内);文件树缩进在类里按深度算。

- **改了多少**:36 个文件 —— 样式与界面 29(`web/src`)、底线测试 1、变异脚本 4(1 份新的 + 3 份锚点随迁)、文档 2;
  服务端一个字没动;调用点上 `sansheng-button-sm` 30 处。
- **走查**(评审实例;从主仓库重建沙箱之后又量了一遍,与改完当时一致):按钮高度只剩 **28px(29 个)与 24px(90 个)** 两种;
  过小的点击目标 **48 → 35**(余下推进图 25 → P8、语料 10 → P9);小字 0;18 页控制台 0 异常、0 坏响应。
- **变异**:新 `.probe/mutation-button-scale.py` **37 条**(35 条实测变红 + 2 条负对照全绿);**3 个锚点随迁**
  (`p4-settings` / `p5-rail` / `p6-projects` —— 这一批改到了它们钉着的调用点,静态审计报出来的);
  其余 **44 份串行真跑一遍,全部符合预期**(`own-kit` 96 条那一份最慢,约 40 分钟)。
- **基线(这一批提交时)**:3846 passed / 4 failed / 211 test files(见顶部那条)。
- **记下**:还有 3 个按钮挂着 `ss-link`(角色配置页的勾选编辑器与历史面板)—— P7b 重写那两块时一并处理;
  勾选框的行内 `cursor: pointer` 留着(那是光标,不是几何)。

### P7a · 成员页:卡 = 角色 + 状态 + 一行话,五个人排成一行,已结项的项目没有「此刻」(2026-12-08)

**起点**(评审实例上走查 + 静态片段页逐态看):一张卡最多**七行**(角色名 / 两个光秃秃的数字角标 / 状态行 / 实时行 /
手上的活逐条 / 欠什么 / 待办数 / 预算用尽 / 最后动作)—— 把面板里的话又说了一遍;五个人齐刷刷「此刻没在跑」不是信息;
板用 `auto-fill` + 每张最窄 260px,常见窗口宽度下排成 **4 + 1**,第五张孤零零挂在第二行;卡上印着成员编号;
「运行态读不到 / 叫醒 / 预算用尽 / 未终态 / 快照」这一套说法;同一个时刻在不同浏览器里格式不一样(`toLocaleString`)。

- **卡**(`components/members/MemberCard.tsx` + `activity.ts` 的 `memberLine`)= 角色名 + **带意思的角标**(「N 件待做」
  「配置 N 处」)+ 状态行(`TurnStatus`)+ **一行话**(正在写 > 在做 > 停住了 > 接下来,只挑一件说)+ 最近一条记录。
  已结项的项目换成「参与几条工作项 · 产出几件工件」,状态行不出。
- **五个人排成一行**(`styles/globals.css` 成员板那一段):排布跟**容器**宽度走 —— 外层 `.ss-member-board-wrap`
  (`container-type: inline-size`)+ 里面的网格五列;容器 < 884px 三列、< 560px 两列、< 360px 一列;每一档卡片不窄于 170px。
  ⚠️ 网格不能查它自己(容器查询只对后代生效),所以外面必须有一层 —— 两个类成对出现(哨兵钉着)。
  阈值 884 不是拍的:5×170 + 4×8 = 882,写成 880 的时候五张卡是 169.6px,是**测试按这几个数逐档算**之后改的。
  这是全仓第一次用容器查询。实测板容器宽 914(1280)/ 1000(1366)/ 1074(1440)/ 1096(≥1512,封顶),一行五张
  (176 / 194 / 208 / 213 px);1100 与 1024 下 3 + 2;900 下三行。
- **早已存在的缺陷,这次才看见**:整张卡是一个 `<button>`,里面还嵌着一个「?」按钮 —— `<button>` 套 `<button>` 是无效的
  HTML,浏览器会把它们拆开(片段页上卡是碎的才看出来)。卡里不放「?」(`TurnStatus` 的 `help` 开关);
  判据是**渲染层**的:`tests/web/members-board.test.ts` 的 `nestedControls`(标签栈扫描,带自检)。
- **按组织里的上下先后排**(`membersInOrgOrder`):`ROLE_LABEL` 的键序 = `ORG` 的序(`tests/web/role-names.test.ts` 钉着)。
- **进来时不替用户展开第一个成员**:选中只认 `?member=`。
- **已结项的项目没有「此刻」**:卡上不说、面板里没有「此刻没在跑 / 已跑 / 手上的活」、**连运行态那一份都不取**
  (`useProjectLive(null)`,哨兵钉在源码上);计时器 1 秒 → 1 小时;「正在说什么」那一块不出(标题换成「说过的话」);
  空的身份摘要行不占位。
- **措辞**:状态行四态各一句(「正在读取此刻的状态…」/「此刻的状态读不到」/「在跑 · 已跑 9 秒」+ 为什么在跑 /
  「停住了,需要你看」/「此刻没在跑」);「试了几次都没推进,平台不再自动重试」只有一种写法(`exhaustedFact`),
  面板里只说一遍;「运行态读不到」全站换成「此刻的状态读不到」(对话页 / 工作项 / 工件 / 成员同一句);
  时刻与时长**写死格式**(`lib/vocab.ts` 的 `fmtTime` / `fmtTimeFull`:「10/07 17:14」「2026-12-08 10:52:18」;
  `activity.ts` 的 `formatAge`:「1 分 5 秒」「1 小时 2 分」「2 天 5 小时」)—— `toLocaleString` 的输出随系统语言变。
- **内部编号退进「技术细节」**(成员编号 / 角色编号);悬停里不写契约字段名;不由工作项产出的工件写「工作项之外」;
  操作记录里写工作项标题(`workTitleOf`);关系栏的空标题不占位;面板里「他产出了什么工件」排在对话与操作记录**前面**
  (看成员先看他交了什么)。词表哨兵 +4 条规矩(`UI_TERM_RULES`:读不到此刻 / 试过没推进 / 状态有多旧 /
  没做完的工作项),另一条「平台自动派工」多收一个说法(「排空」);词条 `member.runtime` 改叫「此刻」。
- **判据**:`members-board` 8 → 19、`members-activity` 40 → 53、`members-conversations` 14 → 19、`turn-log-refresh` 10 → 12
  (「未结束」的说明行不许说成「还在跑」—— 负样本从只列禁用词改成**必须出现如实的那两句**)、`entity-meta` +1、
  `relations` +1、`role-names` +1、新 `time-format` 4 条(两个函数都不问系统语言)。
- **变异**:新 `.probe/mutation-p7-members.py` **46 条,46/46 实测变红**;**4 个锚点随迁**(`members-board` M1 / `relations` M12 /
  `projects-page` P9 / `ui-vocabulary` M3);锚点落在这一批改到的文件上的 **13 份在工作副本里串行真跑一遍,全部符合预期**
  (`relations` 10 · `ui-vocabulary` 10 · `projects-page` 40 · `agent-conversations` · `entity-spine` 8 · `p5-rail` 42 ·
  `p4-settings` 56 · `p6-projects` 58 · `own-kit` 96/96 · `wave1` 7 · `wave5` · `wave2e` · `long-turns` 51/51;`members-board` 3/3 单跑)。
  ⚠️ 写这份脚本时抓到的两条教训:**变异的靶子要在的那份测试里真的有那条用例**(S3 点名了另一份文件里的用例 ⇒ 拆成两条);
  **只列禁用词的负样本是弱的**(L1 把「未结束」的说明改成「这一轮还在跑」却没红 ⇒ 改成必须出现如实的那两句)。
- **怎么做的**(这一批第一次用):主仓库当时在串行跑变异(期间一个字不许改、也不许读),所以成员页在
  **另一个工作副本**里做(`git worktree add --detach` + 软链 `node_modules`),做完按文件三分搬回
  (只在工作副本里改过的直接拷;两边都改过的以 `599bf15` 为底做三方合并)—— 32 个文件里 1 处冲突(成员卡,手合);
  搬完逐个 `cmp`:32 个文件与工作副本逐字节相同。
- **走查**(评审实例,从主仓库重建之后):成员页过小的点击目标 **53 → 20**;小字 0;18 页 0 异常、0 坏响应。
- **基线(P7a 提交时)**:3884 passed / 4 failed / 212 test files(见顶部那条);web 侧 87 文件 1434 条全绿;
  文字预算四个基线按实测收紧(`MembersSection` 439 → 400、`activity` 271 → 259、`AgentConversations` 216 → 191、
  `WorksSection` 1259 → 1257 —— 搬回主仓库之后逐个数过,注释里的差值一并改准)。
- **记下归后面几批的**:工作项页的「推进」视图还有 25 个过小的目标(P8);`MembersSection.tsx` 仍是一个文件(拆文件没做);
  操作记录里 `event.durationMs` 仍按原样显示「ms」(诊断用的记录,不改);成员卡上角标的「配置 N 处」点进去是
  「角色配置」卡(P7b 已重做那一页的措辞)。

### P7b · 角色配置页:一份提示词一行,勾选就在工具表上,没保存就走会拦一下(2026-12-08)

**入口**:成员页「角色配置」卡上的「打开角色配置」(`#/harness`,不占一级导航)。

**起点**(提交 `30a3346` 上的评审实例走查,`18-harness` 那一页实测):可见文字 **6,868 字**、
大块文字 **10 处** —— 全站文字最多的一页。逐条看下来是六个毛病:

1. 每份提示词把**前 500 个字**铺在页面上(五个角色二十来份),每条历史版本再各占一行;
2. 内部叫法满屏:「集合文件」7 遍、「实得」4 遍、「ceiling」3 遍,角色编号印了 10 遍;
3. 一打开就为**每份提示词各发一次**历史请求(没人看);
4. 工具清单的勾选编辑器是**一排排英文工具名**,「这个工具是做什么的」那张表却收在另一个折叠块里 ——
   两样东西说的是同一批工具;
5. 工具清单**读不出来**时,编辑器整块消失,「恢复出厂」跟着一起没了(页面上没有出路);旁边还留着一句
   2026-11-15 起就不成立的「界面不提供写面」;
6. 「恢复到这一版」点一下就恢复,**没有确认**;两种「没有」(读到的配置里一个角色都没有 /
   地址点名的角色不存在)写的是同一句话,注释里却说「分开说」。

**现在**

- **提示词一行一份**:状态 · 标题 · (共用于几个角色)· (未保存)· `[字数 · 历史版本几份 · 查看全文 · 编辑]`
  (右侧四个是一组,900 宽窄屏时整组换到第二行,不会把「编辑」单独挤掉)。
  全文与历史版本点了才出;历史那一块是 `<Disclosure lazy>`(`web/src/components/ui/primitives.tsx` 的新参数:
  子内容等展开才挂上)—— 收着的时候一个请求都不发,展开恰好发一次。
  ⚠️ **这一条改了 2026-10-08 的一处裁决**(用户原话「截断前 500 个字,可以展开全部」):默认从铺 500 个字改成一行,
  两个按钮都还在、可逆。会在汇报里单独标出。
- **勾选编辑器就是带勾选框的工具表**(类型 · 名称 · 一句话作用;`ToolTable` 的 `picking` 与 `compact` 两个参数):
  没勾的那一行整行变暗;点名字也能勾(名称那一格是勾选框的 label);写给模型的完整原文另起一个折叠块。
  一句话作用由 `toolOneLine` **只截取、不改写**(取到第一个句号;括号没闭合的半句不要;最长 60 字)——
  改写就是第二份真相,而两份漂开时屏幕上看不出来。说明缺席(服务比界面旧)时退化回只有名字的勾选框,不画空表。
  下方紧挨着的两行重复说明(「在下面勾选…」与「勾上 = …」)合并成编辑器开头一行。
- **左列角色清单跟着滚**(`sticky top-4`):滚到长角色底部时不用翻回页顶就能换角色。
- **措辞换成普通话**(`web/src/components/harness/judgments.ts` 仍是唯一来源;词表哨兵新增七条规矩):
  「集合文件 / 工具集文件」→ **工具清单**;「实得」→ **可用工具 N 个**;「求解不了(组织未播种)」→ **算不出来(组织还没建好)**;
  「ceiling / 架构上界 / 代码内常量」→ **权限上限**;「提示词单元」→ **提示词**;「回滚」→ **恢复到这一版**;「甲方接口」→ **对接甲方**。
  段名:「提示词 / 可用工具 / 权限边界」;角色编号与每份提示词的文件路径收进页尾的「技术细节」。
- **工具清单读不出来时有出路**:编辑器那一块换成「恢复出厂」(服务端 `POST /api/harness/tools/:role/reset`
  是先备份再删文件,清单坏了也走得通);三条红告警只收「出了问题」的,「清单收回了哪些工具」是事实、画成一行。
- **「恢复到这一版」要过一道确认**,并把后果说清(「被替换的那一版留在历史里,还能再恢复。」)。
- **两种「没有」分开说**;页头是「角色名 + (对接甲方)+ 一句状态」,不印编号。
- **没保存的修改不静默丢**(与设置页同一套,2026-12-07 P4 建立的原则):
  - 两种草稿都住在工作台里(`web/src/components/harness/useHarnessWorkspace.ts`):提示词正文按 unit id、
    工具勾选按角色 —— **同一页里换角色 / 换成员不丢**;此前工具勾选住在编辑器自己的 state 里,换一个角色就没了;
  - 「有没有没保存的」只有一处判法(`web/src/components/harness/unsaved.ts`):编辑器自己的「未保存」、
    离开守卫、底部那一条提示都从这里拿;
  - 离开页面由 `app/leaveGuard.ts` 的 **`useLeaveGuard`** 拦下(设置页原先写在面板里的三段 —— 登记 / 关标签页那一问 /
    记下去处 —— 收进了这个钩子,**三个编辑面共用一处实现**,哨兵钉住 `setLeaveGuard(` 与 `beforeunload`
    在 `web/src` 里只出现在这一个文件);被拦下之后页面**根部**出一条 `LeaveBar`(`web/src/components/ui/SaveBar.tsx`:
    保存条从设置页挪成的通用件):「刚才没有跳转 —— 这里有未保存的修改」+「继续编辑 / 放弃修改并离开」。
    整页滚动的长页面上它用 `position: sticky` 贴着滚动容器底边(**必须是那一页的最后一个子元素**,哨兵逐字钉到根节点的收尾);
  - 成员页那张配置卡的**工作台由页面持有**(`MembersSection` 调 `useHarnessWorkspace({ enabled, inPage, onApplied })`,
    卡只负责画):卡随「点开了哪个成员」换角色,卡一卸载草稿就没了。没点开任何成员时不取数;
    **每次挂载只取一次**(再取一次会把没保存的草稿冲成服务器上的正文)。
  - ⚠️ 工作台**不自己建路由**:换页用的 `navigate` 由调用方递进来 —— `useAppLocation` 每多一份实例,
    浏览器后退被拦下时就多压一条当前页的历史(每个实例各压一条)。

**走查抓到的一个既有缺陷(不是这一批引入的)**:`ToolSetEditor` 的勾选与确认态是组件自己的 state,而换角色时
React 复用同一个组件实例 ⇒ 从业务经理切到研究员,研究员的 16 个工具里有几个显示没勾、亮着「未保存」;
**那时点「保存」会把业务经理的清单写进研究员**。SSR 测试够不着(钩子在服务端不跑)。修法两层:
勾选交给页面按角色保管(见上)+ 编辑器里层按角色重建(`key={props.role.role}`,只为清掉上一个角色留下的
「确认恢复」与「已保存」)。判据:源码那一行 + 评审实例上的真浏览器走查(换角色之后变暗的行必须是 0)。

**测试**:`harness-by-role` 42 → **56**、`harness-manage` 24 → **31**、新 `disclosure-lazy` **6**、新 `harness-unsaved` **14**。
**变异**:`.probe/mutation-p7b-harness.py`(新,**153 条**,含 U 系列「没保存的修改」);
`.probe/mutation-p4-settings.py` 八条锚点随迁(P1–P6 保存条换文件、P7 / P12 进钩子、P13 改成面板递给钩子的 `inPage`)。
第一轮 10 份串行真跑:`p7b-harness` 146 OK / 3 MISS(U25 漏钉 `onCheckedChange`、U27/U35 的松正则吞掉了后面的节点 ——
全是弱断言),其余 9 份全部符合预期(`p4-settings` 56/56、`p7-members` 46/46、`own-kit` 96/96、`wave1` 7/7、
`relations` 10/10、`ui-vocabulary` 10、`button-scale` 37、`text-budget` 5/5、`p3-about` 12);
补强 3 条判据并做完走查后的三处小修(合并说明行 / 左列 sticky / 提示词行尾分组)后,最终源码上重跑受影响的 4 份:
`p7b-harness` **153/153**、`ui-vocabulary` **10/10**、`button-scale` **37/37**、`text-budget` **5/5**(全 0 漏网)。

**走查**(评审实例,真浏览器):`#/harness` 可见文字 **6,868 → 972**、大块 **10 → 0**、过小目标 0、小字 0、
点击目标 48 → 42,`11-member-open` 502 → 484 字,其余 16 页一字未变。
交互(`harnessprobe.mjs`):首屏 12 个勾选框、0 条历史请求;点「查看全文」出全文不发请求;展开历史恰好 1 次请求;
「恢复到这一版」先出确认;取消勾选整行变暗并亮「未保存」;切每个角色变暗的行都是 0;900/1100 宽无溢出且提示词行尾整组换行;
长角色滚到底左列角色清单仍在视野内可点。
守卫(`guardprobe.mjs`):没改过直接走;角色配置页的工具勾选与提示词草稿换角色不丢不串、点左栏被拦(滚到顶/底都在视野里、
贴容器底边 16px)、后退在页面内放行、刷新弹 `beforeunload`(点留下仍在)、点「放弃修改并离开」真的跳转且回来干净;
成员页换成员不丢、切分段被拦、离开干净;设置页迁到同一个钩子后行为一字未变。0 异常、0 坏响应。

**基线(P7b 提交时)**:**3925 passed / 4 failed / 214 test files**(比 P7a 多 41 条,逐文件比);
web 侧 89 文件 **1475** 条全绿;文字预算总量 13,843 → **13,748**。
**记下(没做的)**:出厂提示词正文标题里还留着旧角色名(「编码工 / 研究工 / 质检审查员」—— 属正文内容,不再露在默认屏上,
留给用户决定要不要动);角色配置页与成员页的离开提示条刻意不给「一键全部保存」(各份提示词与各角色工具清单各自独立保存);
成员面板「他产出了什么工件」里的裸工件编号归 P8;`MembersSection.tsx` 仍是一个文件;`event.durationMs` 的「ms」不动;
走查词表扫到的 `harness`×1 / `business_manager`×1 来自文件位置路径、`语料`×4 来自工具说明原文,属有意保留的技术事实。

### P8 · 工作项 + 工件:推进图点击目标达标、分段条不撑满、工件行不再控件套控件(2026-12-08)

- **推进图 25 个过小目标归零**(`WorksSection.tsx`):每个工件点的透明命中圆从 `r={TL_DOT_R + 3}`(15×15)扩成 `r={12}`(24×24,点击目标下线),视觉圆点大小不变。
- **分段条不撑满整行**(`globals.css`):`.ss-seg` 补 `justify-self: start`,在工作项页的 `.grid` 容器里收紧到内容宽度。
- **「选中的工作项」裸编号收进「技术细节」**(`WorksSection.tsx`):右上角的裸 `wk_…` 移进卡片底部的 `<Disclosure summary="技术细节">`(与成员页 / 角色配置页一致);「未给验收判据 —— 质检只能对照上面的目标散文判断」改普通话「没有写验收标准 —— 质检会对照上面的目标判断」。
- **工件行不再控件套控件**(`ArtifactFlow.tsx` + `globals.css`):`<button className="ss-artifact-row">` 里原先嵌着 `<span role="button">验收</span>`。整行改为 `<div className="ss-artifact-row">`,左半是打开详情的 `<button className="ss-artifact-row-main">`,右半是同级独立 `<button className="sansheng-button sansheng-button-sm">`。
- **源码级 AST 哨兵**(`tests/web/ui-floor.test.ts` ⑦):全仓 TSX 不许出现交互控件嵌套(`button` / `a` / `input` / `select` / `textarea` / `summary` / `role="button|link"`),含自检样本。
- **走查**(评审实例 2790):`06-works-progress` 过小目标 **25 → 0**(全站 18 页里除 P9 语料页 10 个外其余 17 页全 0);小字全站 0。
- **基线(P8 提交时)**:**3928 passed / 4 failed / 214 test files**(比 P7b 多 3 条:`artifact-timeline` 32 → 33、`ui-floor` 31 → 33)。

### P9 · 知识(语料)页:全站 18 页过小点击目标归零、不印裸 `m_…` 编号、正文走 Markdown(2026-12-08)

- **10 个过小目标归零**(`MemoryPage.tsx` + `globals.css`):语料块来源链接补 `className="ss-link"`,`a.ss-link` 上下垫高 4px → 5px(12px 字号下 14+10=24px),外层去掉 `truncate` 裁剪改为 `flex items-center gap-1 flex-wrap`。
- **不印裸 `m_…` 编号与内部词**(`MemoryPage.tsx`):消息类来源链接文字改为「查看对应对话」(原编号留在 `title`),「FTS 索引」→「全文索引」,去掉 `(drifted)`。
- **语料摘要与全文走 `<Markdown>`**(`MemoryPage.tsx`):不再直接露 `**` / `###` 裸符号。
- **走查**(评审实例 2790):`15-memory-corpus` 过小目标 **10/33 → 0/33** —— **全站 18 页小字 0、过小点击目标 0**。
- **变异**:`wave2e` M6 与 `p5-rail` X1 锚点随迁;`wave2e` 实测全红复原绿。
- **基线(P9 提交时)**:**3928 passed / 4 failed / 214 test files**(条数不变)。

### P10 · 收口小缺口:已结项成本详单说明与不存在对话禁用输入(2026-12-08)

- **已结项项目的成本详单**(`Cost.tsx` + `ProjectRecords.tsx`):`CostBreakdown` 接 `finished` 参数,已结项且最近 N 天无新花费时明说「项目已结项,最近 N 天没有新花费(全历史见概览)」,不再只说「最近 7 天没有花费」。
- **不存在的对话禁用输入区**(`ChatSurface.tsx`):当 `!draft && conversationId !== null && row === null && error !== null` 时,输入区与发送动作均禁用,防止消息发进空气。
- **变异**:`long-turns` T16 锚点随迁,50 份脚本锚点审计 0 失配。
- **基线(P10 提交时)**:**3928 passed / 4 failed / 214 test files**(条数不变)。





