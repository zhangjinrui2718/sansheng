# 三生 · 领域模型与页面契约(事实底稿)

> **地位**:事实,不是意图 —— 每一条都能用一条命令对着代码核出来。以代码为准;改到相关结构时顺手更新本文。
> **用途**:前端设计的判据底稿(设计见 `DESIGN-FRONTEND-V2.md`);哨兵测试可直接引用本文的端点与闭集。
> **基线**:`feat/conversation-model` @ `feec156`(2026-12-06,领域模型重构批 1–5 之后)。
> **方法**:逐文件核对 —— `shared/types/platform.ts`(读模型)、`migrations/001–044`(存储)、
> `src/platform/transport/http.ts`(73 条路由)、`web/src/lib/api.ts`(前端唯一认识 `/api/...` 的文件)、
> `stores/`(connection / projects / conversations 三域)、`app/router.ts` + `app/App.tsx` + `app/Sidebar.tsx`
> (壳与地址)、`features/*`(页面区块 —— 2026-12-07 起全部在 `features/`,`routes/` 目录已删)。
>
> **2026-12-06 复核范围**:§1–§4、§5 的「全局壳 / 业务经理页 / 项目页」、§6、§7 逐条对着代码重核;
> §5 的「记忆 / 设置 / 关于 / Harness」四段沿用 2026-11-21 的核对,这次只核了入口与数据源。
> 批次台账与判据在 `AGENTS.md`「领域模型重构批 1–5」各节。

---

## 1. 领域模型图

以**库表为准**(读模型是它们的投影):

```mermaid
erDiagram
    projects {
        string id PK
        string name "项目名"
        string goal "目标原文"
        json acceptance_criteria "结构化验收判据(031)"
        string status "draft|active|paused|done|abandoned"
        datetime close_consented_at "甲方同意收口时刻(034,可空)"
        int version "版本链(023)"
    }
    agents {
        string id PK
        string role "五角色闭集"
        string display_name "中文名唯一来源ORG"
    }
    project_assignments {
        string project_id FK
        string agent_id FK
        datetime removed_at "软删除=移出项目"
    }
    project_sessions {
        string id PK
        string project_id FK "挂在哪个项目,可空=没挂项目的对话(043)"
        string kind "open|project|delivery"
        string channel "internal|client"
        string deliverable_artifact_id FK "非空=交付对话"
        datetime last_read_at "已读到哪(043,可空)"
        datetime archived_at "已归档(043,可空;只归档不删除)"
    }
    session_messages {
        string id PK
        string session_id FK
        string agent_id FK "可空=甲方或平台"
        string kind "user|assistant|thinking|tool|system"
        string origin_source "turn|broadcast(019)"
        string trigger_kind "user|todo(019)"
        string todo_kind "触发待办(23种闭集,022)"
    }
    works {
        string id PK
        string project_id FK
        string parent_work_id FK "容器层级"
        string assignee_agent_id FK "负责人"
        string status "open|in_progress|blocked|done|failed|cancelled"
        string review_state "none|pending|done(013)"
        int priority "0-9 默认3(032)"
        datetime confirmed_at "甲方确认开工(033,可空=派工门拒绝)"
    }
    work_deps {
        string work_id FK
        string depends_on_work_id FK "边方向=前置→本条"
    }
    artifacts {
        string id PK
        string project_id FK
        string work_id FK "可空=决策类工件(014)"
        string author_agent_id FK
        string kind "11种闭集"
        string status "open|accepted|rejected|superseded"
        string deliverable_type "html_report|code_service"
        string body_path "正文只在项目仓,库不存内容"
        string commit_sha "回填HEAD"
    }
    artifact_links {
        string from_artifact_id FK
        string to_artifact_id FK
        string rel "parent|depends_on|answers"
    }
    blockers {
        string id PK
        string project_id FK
        string severity "low|medium|high|critical"
        string status "open|acknowledged|resolved|deferred|rejected"
    }
    blocker_blocks {
        string blocker_id FK
        string work_id FK "卡住哪条工作项"
    }
    asks {
        string id PK
        string project_id FK
        string from_agent_id FK "发起角色"
        string to_agent_id FK "被问角色"
        string hypothesis "假设(必填)"
        string status "open|answered|escalated|cancelled|expired"
    }
    client_questions {
        string question_artifact_id PK "问题即工件"
        string answer_artifact_id FK "回答落decision工件"
        datetime answered_at "甲方已答"
        datetime consumed_at "业务经理已处置"
    }
    review_verdicts {
        string work_id FK
        string verdict "pass|fail"
        string finding_artifact_id FK "结论工件"
    }
    delivery_verdicts {
        string artifact_id FK
        string verdict "accept|reject"
        string note "退回原因=下一轮任务输入"
    }
    dispatch_events {
        string id PK
        string project_id FK
        string kind "work_done|work_failed|work_blocked|blocker_opened|work_cancelled"
        datetime consumed_at "业务经理成功回合后消费"
    }
    dispatch_attempts {
        string project_id FK
        string todo_key "项目+待办键"
        int attempts "预算默认3"
        datetime notified_at "灯亮=平台已放弃并播报"
    }
    turn_usage {
        string id PK
        string project_id FK "可空=没挂项目的对话里的回合"
        string work_id FK "可空=平台回合"
        string agent_id FK
        int input
        int output
    }
    memory_fragments {
        string id PK
        string kind "fact|preference|project|context|summary"
        float importance "会淡忘"
        string source_project_id FK "可空"
    }
    memory_profile {
        string key PK
        string value_json "结构化画像"
    }
    knowledge_chunks {
        string id PK
        string project_id FK
        string source_kind "artifact|message"
        string tier "primary|material|null(030)"
        string sha256 "只存索引不复制正文"
    }

    projects ||--o{ project_assignments : "编制"
    agents ||--o{ project_assignments : "任职"
    projects |o--o{ project_sessions : "挂在哪个项目(可空)"
    project_sessions ||--o{ session_messages : "消息"
    agents ||--o{ session_messages : "发言人"
    projects ||--o{ works : "拆解"
    works ||--o{ works : "父子容器"
    works ||--o{ work_deps : "作为前置"
    works ||--o{ work_deps : "作为后继"
    agents ||--o{ works : "负责"
    projects ||--o{ artifacts : "产出归属"
    agents ||--o{ artifacts : "作者"
    works ||--o{ artifacts : "产出边(014)"
    artifacts ||--o{ artifact_links : "从"
    artifacts ||--o{ artifact_links : "到"
    projects ||--o{ blockers : "阻塞"
    blockers ||--o{ blocker_blocks : "卡住"
    works ||--o{ blocker_blocks : "被卡"
    projects ||--o{ asks : "内部提问"
    agents ||--o{ asks : "问与被问"
    artifacts ||--o{ client_questions : "问题即工件(020)"
    artifacts ||--o{ client_questions : "回答工件"
    works ||--o{ review_verdicts : "被质检(021)"
    artifacts ||--o{ delivery_verdicts : "被验收(029)"
    projects ||--o{ delivery_verdicts : "归属"
    artifacts ||--o{ project_sessions : "交付对话容器(017/043)"
    projects ||--o{ dispatch_events : "排空outbox(013)"
    projects ||--o{ dispatch_attempts : "尝试预算(013)"
    projects ||--o{ turn_usage : "用量(018)"
    agents ||--o{ turn_usage : "花费者"
    works ||--o{ turn_usage : "为哪件活"
    projects ||--o{ knowledge_chunks : "语料来源(028)"
    projects ||--o{ memory_fragments : "记忆来源项目"
    projects ||--o{ change_requests : "变更(008)"
    projects ||--o{ meetings : "会议(009)"
```

**领域模型一句话**:对话归甲方与业务经理,**挂在哪个项目可空**;项目是组织的工作间。
两类东西只通过「挂在哪个项目」这一条可空的边相连 —— 对话不是项目的附属品,项目也不依附对话。

```
对话 ──(挂在哪个项目,可空)──▶ 项目
甲方 ↔ 业务经理的往来            目标 / 状态 / 成员
· 没挂项目的对话(kind=open)      工作项(树 + 依赖)
· 项目对话(每项目恰一条)         工件 → 交付物 → 飞书
· 交付对话(每份交付物一条)       质检裁决 + 甲方验收
```

另有两条**不在库里的领域事实**:① 项目工作区 = 每项目一个 git 仓
(`<workRoot>/projects/<projectId>/`),工件正文与代码服务住在盘上,库只存索引
(`body_path`/`body_sha256`/`commit_sha`);② harness = 每角色的提示词单元与 L2 工具面
文件(盘上,自带 git 历史),`ceiling` 等角色属性是代码内常量。

## 2. 读图四把钥匙

1. **`project_sessions.project_id` 可空 = 没挂项目的对话**(043 之前叫「接待会话」、全局只许一条;
   043 起可以有很多条)。数量上唯一的是**项目对话**(`kind='project'`,每个项目恰一条 ——
   部分唯一索引 `idx_session_project_conversation`);`kind='delivery'` 是交付对话(以前叫「交付线」)。
   没挂项目的对话不是项目,没有 works/artifacts。对话**只归档不删除**(`archived_at`)。
   **运行时的事实与它对齐(批 3)**:一个回合跑在哪条对话上,「忙」就记在**它挂的项目**上
   (没挂项目 = 这条对话自己)—— 两条没挂项目的对话各跑各的,互不算忙;在没挂项目的对话里立项,
   **这条对话本身变成**那个项目的项目对话(同一个 id、消息一条不搬),在已挂项目的对话里立项则给
   新项目另建一条项目对话。
2. `client_questions` 的**主键就是工件 id** ——「问题即工件」;回答也落 decision 工件;
   `answered_at`(甲方已答)与 `consumed_at`(业务经理已处置)是两个严格分开的时刻。
3. 工件正文**不进库**:`body_path` 指向项目仓;`GET /api/artifacts/:id/content` 现读,
   三态 `ok | unavailable | drifted`(人工改过盘上文件)。
4. 两处 `consumed_at`(`dispatch_events` / `client_questions`)同语义:**结果侧已发生,
   业务经理还没处置** —— `resume_client` 规则读的就是它。

## 3. 闭集清单(精确值;改任何一个都要过 `check:design` 与对照测试)

| 闭集 | 值 |
|---|---|
| ProjectRole | `business_manager` / `project_manager` / `research_worker` / `coding_worker` / `quality_reviewer` |
| ProjectStatus | `draft` / `active` / `paused` / `done` / `abandoned`;读模型派生 `awaiting_acceptance`(库仍 active) |
| WorkStatus | `open` / `in_progress` / `blocked` / `done` / `failed` / `cancelled`;`works.review_state`:`none` / `pending` / `done` |
| ArtifactKind(11) | `decision` `note` `evidence` `hypothesis` `project_brief` `work_brief` `meeting_note` `review_finding` `change_record` `client_question` `deliverable` |
| ArtifactStatus | `open` / `accepted`(定稿,≠甲方验收)/ `rejected` / `superseded` |
| DeliverableType | `html_report` / `code_service`;甲方裁决 `accept` / `reject`;质检 `pass` / `fail` |
| AskStatus | `open` / `answered` / `escalated` / `cancelled` / `expired` |
| Blocker | severity `low`/`medium`/`high`/`critical`;status `open`/`acknowledged`/`resolved`/`deferred`/`rejected` |
| SessionMessageKind | `user` / `assistant` / `thinking` / `tool` / `system`;origin `turn` / `broadcast`;trigger `user` / `todo` |
| 对话(`ConversationKind`) | `open` / `project` / `delivery`(043;`main` / `thread` 是旧取值);channel `internal` / `client` |
| TriggerTodoKind(23) | `answer_ask` `attend_meeting` `review_change` `fix_work_assignment` `resolve_blocked_work` `recover_failed_work` `decompose_project` `execute_work` `review_work` `integrate` `check_integration` `publish_docs` `handover` `report_downstream` `resume_client` `answer_client_message` `wakeup_due` `duty_due` `rework` `rework_rejected` `escalate_stalled_work` `review_undelivered_project` `close_project`;其中进甲方通道的(`CLIENT_FACING_TODO_KINDS`)是 `handover` / `report_downstream` / `resume_client` / `answer_client_message` / `duty_due` |
| 路由(`Route`) | `chat` / `projects` / `memory` / `settings` / `about` / `harness`;项目详情的分段(`ProjectSection`)`overview` / `works` / `artifacts` / `deliverables` / `members` / `records`(缺省 `overview` 不写进地址) |
| 记忆/语料 | fragment kind `fact`/`preference`/`project`/`context`/`summary`;chunk state `ok`/`drifted`/`unavailable`,tier `primary`/`material`/null,source `artifact`/`message` |
| 运行时读态 | live `host`/`unavailable`;content/workspace `ok`/`unavailable`;commits `ok`/`unavailable`/`unreachable`;toolset `absent`/`ok`/`invalid` |
| provider 故障记录 | `failover` / `brake` / `other`;thinking `off`/`minimal`/`low`/`medium`/`high` |

## 4. 交互动线(按真实机制)

1. **派活主线**:甲方消息(WS `send { conversationId }`,`null` = 新开一条对话)→ 业务经理回合 →
   立项(广播 `project_opened`,带 `conversationId`:没挂项目的对话就地变成项目对话)→
   项目经理拆解(`decompose_project`)→ 排空器派工(`execute_work`)→ 执行角色回合
   (工件落仓+库)→ 质检(`review_verdicts`)→ 整合 → 交付(`handover`,开交付对话)→
   甲方验收(`POST /api/artifacts/:id/verdict`)→ 收口判据(11 条)→ 叫醒业务经理 →
   `project_close`。
2. **问甲方**:`ask_client` → 两道限制(同项目未答 ≤2;问题必须锚定某条验收判据原文
   ≥10 字)→ 台账 + WS `client_question` → 对话页输入区上方的**行动区**(V2)→ 答复 →
   decision 工件 + `answered_at` → 业务经理处置(`resume_client` → `consumed_at`)。
3. **汇报合并**:结果写 outbox → 攒 3 条或最老 5 分钟 → `report_downstream`;
   `work_failed` 与 high/critical 阻塞绕过窗口。
4. **打断**:■ 停止 / ■ 中断 / Esc → WS `interrupt { conversationId }`(`channel:"client"`,只停甲方通道);
   范围 = 与「忙」同一个键:挂了项目的对话停整个项目,没挂项目的只停这一条。
   停整项目 = 甲方对业务经理讲(2026-11-11 裁决,无一键停全部)。
   甲方按了停止之后,那条对话里排下的话**不自动续跑**(留给他的下一句一起带上)。
5. **返工**:质检 fail → `rework` 叫醒产出作者(第 3 轮起换人);甲方拒收 →
   `rework_rejected`,note 进下一轮任务。
6. **故障自愈**:分类 → 零副作用可换供应商;限流 / 断网 / 服务端错走**短轴刹车**(30 秒 → 8 分钟封顶),
   额度走**长轴刹车**(30 分钟 → 24 小时封顶),冷却到期放一个探测回合,通了自动续跑并清刹车;
   鉴权 / 回合超时 → `failed` → `work_failed` 交代。排空器的尝试预算按(项目,待办)记 3 次;
   单个回合的上界是看门狗三道闸(无进展 10 分钟 / 单工具 10 分钟 / 每回合工具 200 次;总时长上界缺省不设)。
7. **记忆与语料**:回合边界 → 平台提交 → 幂等索引(零模型调用);业务经理可写用户记忆
   (会淡忘);agent 只读检索语料。
8. **Harness 调整**:成员页 harness 卡 / `#/harness` → 编辑提示词单元(下一回合生效)/
   收窄工具面(突破不了 ceiling)/ 历史回滚。
9. **忙时排队(没挂项目的对话,批 3)**:业务经理正跑回合时甲方又说话 → 落库 + 记
   `queued_client_messages`(此时 `project_id IS NULL`)→ 能补话就补进这一轮;补不了 ⇒ 那一轮结束后
   宿主**自己续跑这条对话**(项目里的对话照旧由排空器 `answer_client_message` 带)。四道闸:轮数上界 /
   provider 刹车期内不跑 / 每句话的尝试预算(`attempts`,默认 3;烧穿只告诉甲方一次,`queued_exhausted`)/
   甲方按过停止的不自动续跑;10 秒兜底定时器多扫一条 SQL(`openConversationsWithQueued`)。
   甲方亲自开口的那一轮把没处置的排队话**全部**带上,不看尝试次数。
10. **业务经理跨项目(批 5)**:在任何一条对话里,项目内工具的调用参数带 `projectId` 就挂在点名的
    项目上(不带 = 这条对话挂的项目;没挂项目又没带 ⇒ 拒绝并指路「先用 `project_list` 查」)。
    解出项目 → 校验它存在、他是成员 → **按那个项目把 scope 门再过一遍**(已收口的项目里只剩读与开下一个
    版本)。翻自己的历史用 `conversation_list` / `conversation_read`(读的是甲方屏上看得到的行)。
    ⚠️ 只对业务经理生效;其余四个角色带了 `projectId` 也是原样透传给工具,没有这道统一校验。

## 5. 页面契约表(2026-12-06 · 领域模型重构之后)

### 全局壳(App / AppShell / TopBar / Sidebar)

- **导航 3 项**:业务经理 / 项目 / 记忆(`app/Sidebar.tsx` 的 `TABS`,顺序即视觉顺序)。设置与关于是顶栏
  右侧的两个图标入口(`#/settings` `#/about`);Harness 管理没有导航项(入口在成员页的 harness 卡,
  深链 `#/harness?role=`)。**恒 3 项**由 `tests/web/about-page.test.ts` 钉住。
- **地址是唯一真相**(`app/router.ts`):`#/chat` `#/projects` `#/memory` `#/settings` `#/about` `#/harness`;
  hash 语法与解析层是纯函数(`parseHash` / `toHash`),未知路由 ⇒ `chat` 且丢弃参数(不白屏)。
  ⚠️ **界面里没有「当前项目」**:项目内的地址一律自带 `?project=`,页面不读 store 里的选择;
  打开哪条对话同样只从 `?conversation=` 来(`app/conversationAddress.ts`,全应用只挂一次)。
- **左栏全路由恒在、可折叠**(折叠只留导航图标);导航以下是哪份列表看页面:业务经理页 = 对话历史
  (`features/chat/ConversationRail.tsx`),项目页 = 项目列表(`components/shell/HistoryRail.tsx`),
  记忆页只有导航。「业务经理」那一项带徽标 = 所有项目里「等你」的总数(待答 + 待验收)。
- **数据**:项目列表由 App 统一取(`GET /api/projects`,所有路由都挂着,WS 事件经 `projectsRevision` 重拉);
  `GET /api/config` 打开时一次、每次保存设置之后再取一次;`GET /api/health` 每 5 秒(连接状态 + **此刻生效**的模型
  —— 设置里换了模型,顶栏跟着换,不用重启;不显示服务器时间);WS 就绪帧 `ready` 不带字段(2026-12-07 起);
  保存设置之后前端重取一次(`stores/settings.ts` 的 `savedRevision`);
  成本只在有真数时渲染(本次连接以来的合计)。WS 是 App 级单例,路由切换不断流。
- **首启四态**(`web/src/entities/setup.ts` 的 `setupStateOf`;2026-12-07 起):设置还在取(什么都不显示)/
  **设置读不到**(单独一屏:带系统原话与「重试」—— 不许说成「没配」)/ **还没接上模型**(没有任何 provider,
  或当前这一条没有密钥 ⇒ 除设置页外都显示「还没接上模型」与「去设置」,`components/settings/SetupScreens.tsx`)/ 就绪。
- **旧地址重定向**:`#/project` `#/works` `#/artifacts` `#/deliverables` `#/members` ⇒ `#/projects` 的对应
  分段(带着项目与选中态,`LEGACY_ROUTES`;点名了 `blocker=` 的落在「记录」分段);`#/chat?project=X` ⇒
  项目 X 的项目对话。落地即把地址栏归一成规范形状。

### 业务经理页(对话)`#/chat?conversation=<id | new>`

对话归甲方与业务经理,挂在哪个项目**可空**(项目对话每个项目恰一条;交付对话每份交付物一条;其余是没挂项目的
对话)。裸 `#/chat` = 最近的一条没归档的对话;`?conversation=new` = 新对话(发出第一句才建行)。
四类「等你表态」卡的判据不动(`entities/streamCards.ts`):未完结的在行动区,完结的在消息里塌缩成一行事实。

| 区块 | 展示(读) | 接受 | 行为 |
|---|---|---|---|
| 左栏:对话历史 | `GET /api/conversations?archived=1`:按最后一条消息的时刻分组(今天 / 7 天内 / 更早);每行 = 标题(服务端算)/ 相对时间 / 未读点 / 「等你 N」(那条对话挂的项目的 待答 + 待验收,读 `GET /api/projects` 的计数);「已归档」一组、默认收起。读不到 ≠ 没有:没查过 / 加载中 / 真的没有 / 读失败(带重试,手上那一份照常显示) | 点一行;「+ 新对话」;行上「归档」/「取回」 | 点行 / 新对话只转发给 App 改地址;归档 `PATCH /api/conversations/:id { archived }` 后重拉列表;当前这条有未读 ⇒ 本地先清零、再 `POST /api/conversations/:id/read` |
| 页头 | 标题(项目对话 = 项目名;交付对话 = 交付物标题;其余 = 第一句话的前 24 个字;草稿 =「新对话」);挂了项目 ⇒「项目详情」链接;「项目此刻」一行 | 「项目详情」链接;■ 中断 / Esc | 中断走 WS `interrupt { conversationId, channel: "client" }` |
| 行动区(全局) | `GET /api/bm/actions`:所有项目的四类表态各一行;当前对话所属项目的那几行排最前、不标项目名;其余带项目名、是真链接(去那个项目的项目对话);零待办整区不出现 | 答问 / 验收 / 收口 / 确认开工(四个 HTTP 端点与 v5 相同) | 完结的表态在消息里塌缩成一行事实 |
| 消息 | `GET /api/conversations/:id/messages`(`limit` / `beforeAt`+`beforeId` 往回翻 / `afterAt`+`afterId` 增量;一页 200)+ 在飞的轮(WS)+ 塌缩的表态事实行;平台通知折成计数行;断线横幅 + 重连对账 | 「加载更早」;文本(Enter 发送) | WS `send { conversationId, content }`(乐观上屏 → 回显换成真 id;回执超时撤回并如实说);没取回过 / 读不到 / 空是三种屏;手上有东西但最新一段没取到 ⇒ 底部一行如实说 |
| 输入区 | 连接态;「正在回答 · 现在发的话会补进这一轮 · Esc 中断」 | 文本;Esc | 草稿的第一句 `conversationId: null`,服务端建行后地址换成 `?conversation=<id>`;首屏还没决定打开哪一条、或草稿的第一句还在路上时不许发 |

⚠️ **这一页的根节点必须撑满页卡(`height: 100%`),只让消息列表滚动** —— 否则输入区与行动区会被挤到视口之外
(2026-12-05 真机走查抓到过;改外壳或页面根节点之后必须在真浏览器里看一眼输入区在不在视口里)。

### 项目页 `#/projects` → `#/projects?project=X&section=…`

**项目 = 列表 → 点开看详情**(2026-12-05,领域模型重构批 1)。三种屏分开(`features/projects/screen.ts`
的 `projectScreenOf`,纯函数):没点名项目 ⇒ **列表**;点名的项目**服务端明说不存在**(`not_found`)⇒
「找不到这个项目」+「回到项目列表」;其余 ⇒ **详情**(别的读失败 —— 断连 / 500 —— 不说「找不到」,
由详情里的各块如实说「读不到」)。

**列表**(`features/projects/ProjectListPage.tsx`):数据 = App 取好的 `GET /api/projects`。
分组判据 = `entities/projectGroups.ts` 的 `groupProjects`(在等你 → 在跑 → 停着 → 进行中 → 已收口;
空组不渲染;**与左栏那份列表是同一份**)。每行:名字 / 职责标记 / 状态点(已收口灰阶)/
非零徽标「待答 N」「待验收 N」(服务端算的 `counts`)/ 目标摘要 / 工作项与工件计数 / 行尾「对话」
(去那个项目的项目对话)。栏头「+ 谈新项目」= 去业务经理的新对话。
四态只有一处写法(`DataState` + `remoteListOf`):列表没到 ≠ 没有。

**详情**(`features/projects/ProjectDetailPage.tsx`):项目从地址来;`useProjectDetail` **只取一次**,
页头与当前分段共用(切分段不重拉)。页头 = 「全部项目」链接 / 名字 / 状态 / 职责 / 甲方 /「对话」;
六个分段页签是**真链接**(每一面都有自己的地址;缺省「概览」不写进地址);「交付物」页签带待验收计数。
左栏点项目 = 右侧换成它的详情,**留住分段与 `view`,选中态不带**(`switchProjectIn`)。

| 分段 | 地址 | 数据 | 内容 |
|---|---|---|---|
| 概览 | `?project=X`(缺省) | `GET /projects/:id` `/asks` `/changes` `/live` `/usage` | 仪表盘「现在最要紧的一件事」+ 目标 + 待你回答 + 成本汇总(`features/projects/ProjectOverview.tsx`) |
| 工作项 | `…&section=works&work=…&view=…` | `/works` `/artifacts` `/blockers` `/live` | 一个画布、三视图切换(依赖关系图 / 推进图 / 工件关系图,缺省**依赖**;`?view=` 进地址,默认值不写进地址)+ 选中的环节面板 + 不挂在环节上的工件(`features/works/WorksSection.tsx` 的 `WorksSection`) |
| 工件 | `…&section=artifacts&artifact=…` | `/artifacts` `/live` | 交付序列:时间倒序一条流;交付物大行(裁决态上屏);行上「在跑」标记;点行进抽屉(事实 / 关系 / 内容)(`features/artifacts/ArtifactFlow.tsx`) |
| 交付物 | `…&section=deliverables&view=…&artifact=…` | `GET /projects/:id/deliverables` `/artifacts` `/works` | 页头计数(服务端算)+ 视图切换(待你验收 / 全部)+ 每份一张卡(状态 / 飞书地址 / 验收 / 全部裁决历史);验收 `POST /artifacts/:id/verdict`(`features/deliverables/DeliverableBoard.tsx`) |
| 成员 | `…&section=members&member=…` | `/members` `/live` `/member-conversations` `/agents/:id/conversations` `/agents/:id/turn-events` `/artifacts` `/works` `/harness` | 全员并发板(每成员一张卡、同屏常渲染)+ 点卡在板下展开面板(正在做什么 / 他说了什么 / 他做了什么 / 产出的工件)+ 角色 harness 卡(`features/members/MembersSection.tsx` 的 `MembersSection`) |
| 记录 | `…&section=records&blocker=…` | `/asks` `/changes` `/live` `/messages`(kind=system)`/usage` `/workspace` | 平台记录(需要你动作 / 记录)+ 内部协作 + 变更记录 + 阻塞 + 成本详单 + 文件系统;`blocker=` 定位并高亮那条阻塞(`features/projects/ProjectRecords.tsx`) |

⚠️ **飞书文档只给外链,不内嵌**(全站不许出现带 `src=` 的 iframe)。
⚠️ **合规类记录不派生状态** —— 那个回合确实没留工作记录,平台不替模型补,任何「已解决」都是编造现场。

### 记忆页 `#/memory`(无参数)

**展示**:统计;三段分段控件(画像 / 碎片 / 语料)—— 画像(不可解析红注)、碎片(按类分组)、
知识语料(机制状态卡 + 待索引预览 + 检索表单 + 块列表;来源带项目坐标,drifted 红注)。
**接受**:检索词;项目过滤;查询 / 清空。
**行为**:全只读(`GET /api/profile` `/api/memory/fragments` `/api/knowledge` `/api/knowledge/chunks`);
检索失败保留上次结果。

### 设置页 `#/settings`(顶栏图标)

**展示**:provider 卡(当前徽标 / 备注 / 供应商 / 模型 / 思考档 / Key 掩码 / Base URL / 工作目录);
保存结果;供应商切换历史(懒加载);**飞书那一节**(开关「文档交付物必须先放到飞书」+ 根文件夹 +
此刻通不通);职责一段(名称 / 节奏 / 什么算做好了);危险区。
**接受**:增删 provider、设为当前、字段编辑、保存;飞书开关与根文件夹;职责的增改与「现在就跑」;重置(两步)。
**行为**:`GET/PUT /api/settings`(Key 空 = 保留旧值);`GET /api/providers`;
`GET /api/diagnostics/provider-failover`;`GET /api/feishu/status`;`GET/POST /api/duties`、
`PUT /api/duties/:id`、`POST /api/duties/:id/run-now`;`POST /api/reset`。

### 关于页 `#/about`(顶栏 `?`)

三张可穷举的表:四态含义 / 词汇表全量(`lib/glossary.ts` 的 `GLOSSARY`)/ 已知不实之处
(`KNOWN_GAPS`,条数以数组为准)。无输入无动作。

### Harness 管理页 `#/harness?role=`(无导航项,深链才达)

**展示**:全局状态条(缺单元 / 无效与陌生集合文件);角色列表 + 徽标;提示词单元(编辑 / 历史)、
工具面(编辑 / 告警)、代码内常量。
**接受**:`?role=`;单元编辑;恢复出厂;查看 / 回滚版本;工具面勾选。
**行为**:`GET /api/harness` `/units/:id/backups` `/history` `/file-at`;`PUT units/:unitId`;
`POST …/reset`;`POST /api/harness/restore`;`PUT /api/harness/tools/:role` + `POST …/tools/:role/reset`。

## 6. WS 契约

**客户端命令(4)**:`send { conversationId, content }`(`conversationId: null` = 新开一条,事件里带回 id;
对话不存在 ⇒ `not_found`,不退回别处;带着旧的 `projectId` ⇒ `bad_command` —— 批 3 到批 4 之间并存过的
过渡形状 `{ projectId, content, sessionId? }` **批 4 已删**)· `answer_client_question`(协议在,UI 走 HTTP)·
`interrupt { conversationId, channel? }`(`channel` 可省 = 旧超集,UI 恒带 client;过渡形状 `{ projectId, channel? }`
已删)· `ping`。

**服务端事件**:`ready` `pong` `message_start`(turn/broadcast 两形)`delta`
`thinking_delta` `message_end`(带 usage)`tool_start` `tool_end` `agent_end`
`project_opened` `client_question` `client_question_answered` `artifact_created`
`work_changed` `blocker_changed` `overdue_asks` `usage_recorded` `cascade_stopped`
`message_queued` `message_steered`(`projectId` 可空:没挂项目的对话里也会排队 / 补话)`error`
(`code: queued_exhausted` 带 `conversationId`:排下的话烧穿了尝试预算)。消息类事件必带 `sessionId`
(= 对话 id);`project_opened` 带 `conversationId`(界面上「去它的对话」的落点)。
**未消费**:`artifact_created`(服务端发射点零调用方)。`usage_recorded` 自 F1 起
store 已消费(顶栏 Σ 本次连接累计;权威值仍在 `GET /usage`);v5 起
`client_question` 的完整载荷已被表态卡消费(此前只 bump revision)。

## 7. 「存在但没有读者」清单(2026-12-06 复核:73 条路由逐条对 `web/src` 的路径字面量)

| # | 事实 | 性质 |
|---|---|---|
| N1 | `PUT /api/profile/:key`:前端有包装(`putProfile`),没有页面调用 | 画像当前纯只读 |
| N3 | WS 命令 `answer_client_question`:前端有方法(`lib/ws.ts` 的 `answerClientQuestion`),没有调用方;答问走 HTTP `POST /api/client-questions/:id/answer` | 协议与实现分叉 |
| N4 | MCP 端点族(8 条:`/api/mcp/servers` 的增查、secrets、删除,`/api/mcp/roles/:role` 的查改与备份,`/api/mcp/dir`)前端零包装 | 与 About 已知缺口一致;今天靠 CLI / 直接调 HTTP |
| N5 | `POST /api/projects` 前端从不调用(只有 GET 列表) | 符合设计(立项只经对话),不是缺口 |
| N7 | `ClientQuestionList.answeredUnconsumed`(F3 计数)前端只解析、不读(`lib/data.ts` 里透传,没有读者) | 塌缩行改按 `answered[].consumedAt` 逐条说态;计数仍是 `resume_client` 的库内判据 |
| N8 | 验收裁决没有单独的 GET 历史端点;全量历史在 `GET /api/projects/:id/deliverables` 每行的 `verdicts`(时间升序,改判一条不丢) | `ProjectDetail.recentDeliveryVerdicts` 只给每份交付物**最新**一条,塌缩行只显示最新 |
| N9 | `GET /api/projects/:id/sessions`:批 4 退役了 `GET /api/sessions` 与 `POST /api/projects/:id/sessions`,这第三个端点留着,前端不再有读者 | 服务端读面留作深链 / 调试 |
| ~~N2~~ | ~~`usage_recorded` store 不消费~~ | **已解**(F1,2026-11-17):顶栏 Σ 本次连接累计 |
| ~~N6~~ | ~~`works.review_state` 不在 `WorkView`~~ | **已解**(D7):`WorkView.reviewState` 原样透出 |
