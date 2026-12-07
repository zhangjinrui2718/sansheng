# 三生前端 V2 · 重做设计书

> **地位**:意图与判据,不是编年体日志。取代 `DESIGN-FRONTEND-UX.md` 与
> `DESIGN-FRONTEND-IA.md` 作为现行前端设计依据(那两份封存为历史,不再追加)。
> 事实底稿仍是 `DOMAIN-MODEL.md`(端点/闭集/动线),本文与它冲突时**以事实底稿为准**。
> **起因**:用户对 v3→v5 重构不满,裁决四词目标 —— **低耦合、高内聚、简约、科技办公**;
> 设计体系参照 Multica(`docs/theming.md` 为其规格书)。
> **范围**:V2 本身只动前端(那时后端契约冻结:62 条路由 + WS 事件面 + 读面);前端换骨架迁内脏。
> ⚠️ **2026-12-06**:之后叠加的**领域模型重构**(对话归业务经理、项目 = 列表 + 详情)**改了后端契约**
> (迁移 043 / 044、WS 指令换成 `{ conversationId }`、73 条路由)—— 那是另一轮,台账在 `AGENTS.md`
> 「领域模型重构批 1–5」。本文已在重构批 6 按现状整理(§1 / §3 / §4.3 / §6 / §7);
> 与事实冲突时以 `DOMAIN-MODEL.md` 为准。

---

## 1. 不变的魂(重做不许碰的东西)

这些是 Sansheng 的产品本质,任何视觉/结构重做都不改动它们:

1. **后端零改动**(指 V2 这一轮):所有端点、读面、WS 契约照旧消费。
   > 领域模型重构(2026-12-05 / 06)**不在这一条之内** —— 它改了后端契约:对话成为一等实体(迁移 043 / 044、
   > 对话的五条读面、WS 指令 `{ conversationId }`),并退役了六条旧读面(含 2026-12-05 那条跨项目的流的
   > `GET /api/bm/messages`;`GET /api/bm/actions` 留给了行动区)。
2. **领域正典链**:**对话 ──(挂在哪个项目,可空)──▶ 项目**;项目里:工作项(树+依赖)→ 工件
   (正文在仓)→ 双裁决(质检 pass/fail + 甲方 accept/reject)→ 交付对话 → 收口 → 版本链。
   对话三种:没挂项目的对话 / 项目对话(每项目恰一条)/ 交付对话(每份交付物一条)——
   见 `DOMAIN-MODEL.md` §1–§2。
3. **四个「等甲方」状态点**是动线的心脏:① 确认开工 ② 答问 ③ 验收 ④ 收口同意。
4. **对话是主轴**:甲方只与业务经理对话;其余角色由排空器驱动,甲方是观察者。
   **业务经理管着很多项目,项目不依附对话**(用户原话「把业务经理单独独立出来,业务经理管着
   非常多的项目,项目作为一个列表,而不是和业务经理的对话有关系」)。**业务经理页 = 对话历史 + 单条对话**
   (2026-12-06,领域模型重构批 4):对话归甲方与业务经理,挂在哪个项目可空;12-05 那一版「一条跨项目的流」
   是过渡形态,已退役。
5. **验证过的行为判据全量保留**:WS 事件只递增 revision、页面回查 REST;「读不到 ≠ 没事」
   四态;interrupt 只停甲方通道;断线如实说;乐观上屏撤回;实体脊四纪律
   (标签契约/邻居有地址/拿不到就明说/真 `<a>`);地址是唯一真相
   (2026-12-06 起 `app/conversationAddress.ts`,取代深链 `?project=` 坐标三纪律)。
6. **v5 中正确的裁决保留**:成员全员并发板;工作项三视图一画布;对话面去角色化;
   表态完结后在流里塌缩成一行事实;已收口项目灰阶。
7. **测试文化**:哨兵钉判据 + 变异自检;不追测试总数,追「每条判据仍被钉住」。

## 2. 动线(甲方的八步,IA 按它组织)

```
谈新项目(「+ 新对话」= 一条没挂项目的对话) → 对话立项 → ①确认开工 → 执行期观察(对话/项目/工作项/成员)
  → ②答问 → 汇报合并窗口(攒3条或5分钟) → ③验收(拒→返工→再交) → ④同意收口
  → 收口后可对话 / 开新版本
```

四状态点的判据与端点见事实底稿 §4;每一步都落在「对话页」或「从对话页一跳可达」。
**「对话」页(导航上叫「业务经理」)= 对话历史 + 单条对话**(2026-12-06):左栏是对话列表,
主区是选中的那一条(`#/chat?conversation=<id | new>`);行动区是**全局**的(不跟着换)。

## 3. 信息架构

### 3.1 布局:恒定三区(工作台形态)

```
┌───────────────────────────────────────────────────────────┐
│ 顶栏:状态·模型·用量 ····························· 设置 ⊙    │  ← frame 底色
│ ┌────────┬──────────────────────────────────────────┐     │
│ │ 左栏    │   页面卡(圆角 page-canvas,浮在 frame 上)      │     │
│ │ 导航×3  │   ┌────────────────────┐ ┌────────────┐ │     │
│ │ ────── │   │      页面内容        │ │ 实体详情抽屉 │ │     │
│对话/项目 │   │                    │ │ (全局,按需) │ │     │
│ └────────┴──────────────────────────────────────────┘     │
└───────────────────────────────────────────────────────────┘
```

- **页面即卡片**(Multica 布局语言):内容区是圆角页卡,带发丝边,浮在 frame 上;
  frame 与页卡两层底色拉开层级。这是「科技办公」质感的最大来源。
- **左栏全路由恒在、可折叠**(折叠只留导航图标;v5 只在对话页出现 → 修「项目仪表盘藏二级链接」的断裂)。
  导航以下是哪份列表,**看当前页面**:
  - **业务经理页 = 对话历史**(`features/chat/ConversationRail.tsx`):今天 / 7 天内 / 更早 + 已归档;
    栏头的入口是「+ 新对话」(一条没挂项目的对话,发出第一句才建行);
  - **项目页 = 项目列表**(`HistoryRail`):按状态分组 —— 在等你 → 在跑 → 停着 → 进行中 → 已收口
    (空组不渲染;分组判据 `entities/projectGroups.ts` 与主区那份列表是同一份);点项目 = 右侧换成它的详情;
    在跑项目带呼吸脉搏点(全站唯一非用户触发动效);
  - **记忆页只有导航**(项目与对话列表都与那一页无关)。

  去某个项目的对话走带项目名的链接(行动区的行 / 项目列表每一行 / 详情页头的「对话」),
  地址 `toProjectConversation({ id, conversationId })`。
- **导航 3 项**:业务经理 / 项目 / 记忆。交付物 / 工件 / 工作项 / 成员是**项目详情里的分段**
  (用户原话「项目是有列表的,项目详情展开才会看到各个工件 交付物啥的」);设置退为顶栏图标
  (低频配置);关于保持 `?` 入口;harness 保持深链。「业务经理」那一项带徽标 = 所有项目里
  「等你答 / 验收」的总数。
  > 沿革(只留这一句,免得再翻旧账):2026-11-21 计划 5 页签 → 11-29 实际是 对话 / 项目 / 交付物 / 工件 /
  > 记忆 → 12-05 第一项改名「业务经理」、当天收成 3 项 → 12-06 左栏那一截按页面分(对话历史 / 项目列表)。

### 3.2 路由

~~`chat / project / deliverables / artifacts / works / members / memory / settings / about / harness`~~
→ **2026-12-05 起:`chat / projects / memory / settings / about / harness`**(3 个页签 + 3 个非导航项)。
项目详情的地址是 `#/projects?project=X&section=overview|works|artifacts|deliverables|members|records`
(缺省分段「概览」不写进地址;选中态 `work=` `artifact=` `member=` `blocker=` `view=` 跟在分段后面)。
旧地址 `#/project` `#/works` `#/artifacts` `#/deliverables` `#/members` 由 `LEGACY_ROUTES` **重定向**到
对应分段(带着项目与选中态;认不得的照旧回对话页),落地即把地址栏归一成规范形状。
**换项目不带选中态**(`switchProjectIn`)。hash 语法与解析层 `app/router.ts` 不变;
~~首帧不清判据~~(`shouldClearSelection`)随「项目与选中态都在地址里」退场。

> **2026-12-06(领域模型重构批 4):对话页有了自己的地址** —— `#/chat?conversation=<id | new>`;裸 `#/chat` =
> 最近的一条没归档的对话。**地址是唯一真相**:判据是纯函数 `decideConversationAddress`
> (`app/conversationAddress.ts`,全应用只挂一次)—— 地址点名了一条就打开它;store → 地址只有「草稿落成」
> 一种,且要等地址真的到了才清那一位。旧的 `#/chat?project=X` 只在对话页被读并重定向到项目 X 的项目对话
> (生成它的地方只剩两个:`router` 的 `toProjectConversation` 兜底与 `entityMeta` 的消息来源,哨兵钉住);
> `app/deepLink.ts` 与「坐标三纪律」退场 —— 界面里没有「当前项目」,项目页的 `?project=` 只是页面自己的状态。
> 项目内的地址一律自带项目、取自**实体自己**的 `projectId`
> (`entityMeta` 的地址助手参数顺序统一「先项目,后实体」);「某个项目的项目对话」用
> `toProjectConversation({ id, conversationId })` —— 知道是哪一条就直接给那一条。

## 4. 交互设计

### 4.1 表态:行动区(取代 v5 流内卡)

- v5 的病:四类卡按锚定时刻长进消息流,随对话滚动漂移,可发现性不稳定。
- 旧收件箱的病:表态与对话上下文割裂。
- **V2 形态:行动区钉在对话页输入区正上方** —— 位置恒定(注意力焦点),仍在
  「聊天框里」(用户裁决的精神),零待办整区消失(简约)。每件待办一行:
  `[状态图标] 一句话摘要 [主按钮]`,点行展开操作表单
  (答问:选项回填/自由文本;验收:附言+接受/要改;收口:同意/先不收;计划:确认开工)。
- 左栏「在等你」分组 + 徽标提供跨项目可见性(不做第六页签 —— 四类表态跟项目内
  对话上下文强绑定,独立 Inbox 会割裂上下文;这是与 Multica 的领域差异)。
- **完结表态仍在流里塌缩成一行事实**(v5 判据保留);`streamCards` 的塌缩逻辑不动,
  只把「未完结卡」的呈现从流内改为行动区。
- **行动区是全局的**(2026-12-05 起跨项目;2026-12-06 批 4 定形):每个项目的表态各跑一遍同一份判据
  (`actionItemsOf` / `streamFactsOf`),再按锚定时刻归并(`entities/bmStream.ts`)。**当前打开的这条对话所属
  项目**的那几行排在最前、不标项目名(读的人就在它里面);其余每行**带项目名、且是真链接**(点了 = 去那个项目
  的项目对话)—— 这是把表态从项目内搬到全局之后,对「上下文割裂」的全部缓解。塌缩的事实行只摆在它所属的那条
  对话里。

### 4.2 对话页

- 消息流保持纯净:甲方 ↔「三生」的对话正文 + 内部回合折叠行 + 平台通知计数行。
- 思考/工具折叠块、流式渲染、Esc/■ 停止(只停甲方通道)、断线横幅 + 发送失败撤回
  乐观上屏、busy 拒收当事实显示 —— 判据与测试随迁不改。
- 没挂项目的对话与项目对话视觉同构(2026-12-06 起:没有「自动进入接待态」—— 裸 `#/chat` 打开最近的一条,
  新对话走「+ 新对话」)。

**2026-12-06(领域模型重构批 4):对话页 = 对话历史 + 单条对话**(取代 12-05 的「一条跨项目的流」;
对话归甲方与业务经理,挂在哪个项目可空):

- **左栏 = 对话历史**(`ConversationRail`):按最后一条消息的时刻分组(今天 / 7 天内 / 更早);每行 = 标题
  (服务端算:项目对话 = 项目名、交付对话 = 交付物标题、其余 = 第一句话的前 24 个字)/ 多久以前 / 未读点 /
  「等你 N」(那条对话挂的项目里待答 + 待验收,读项目列表的计数);归档的收进「已归档」、默认收起、能取回。
- **主区 = 选中的那一条对话**(地址 `#/chat?conversation=<id>`):页头(标题;挂了项目带「项目详情」链接)→
  「项目此刻」→ 消息 → 行动区 → 输入区。**「发给谁」这个选择没有了**:发给谁由打开的是哪条对话决定。
- **「+ 新对话」**(`?conversation=new`)发出第一句才建行(不留空对话);回显把新对话的 id 带回来,地址跟着
  换过去;第一句在路上时输入区锁住(再发一句会被服务端当成再新开一条)。
- **读不到 ≠ 没有**:历史列表四态分开(没查过 / 加载中 / 真的没有 / 读失败带重试,手上那一份照常显示);
  消息没取回过 / 读不到 / 空是三种屏;手上有东西但最新一段没取到 ⇒ 底部一行如实说。
- ⚠️ **对话页的根节点必须撑满页卡(`height: 100%`),只让消息列表滚动。** 外壳的 `page()` 是一层整页滚动
  容器,对话页不定高就会被消息撑到几千像素高 —— 输入区与行动区落到视口之外、页面卡又是
  `overflow: hidden` ⇒ 说不了话、表不了态。这个缺陷 master 上就有(随 V2 外壳批次 1 的滚动包装层一起出现,
  2026-12-05 真机走查才抓到;V2 批次表里的「真机走检」没有抓到它);
  **布局类判据单测量不了,改外壳或页面根节点之后必须在真浏览器里看一眼输入区在不在视口里。**

### 4.3 其余域

| 域 | 要点 |
|---|---|
| **交付物(项目详情的分段,2026-12-05;2026-11-29 曾是一级)** | 一个项目的全部交付物在一处:页头计数(服务端算)+ 视图切换(待你验收 / 全部)+ 每份一张卡(状态 / 飞书地址 / 验收 / 裁决历史)。飞书文档只给**外链**不内嵌;验收理由框默认收起(紧凑形态) |
| **工件(项目详情的分段,2026-12-05;曾是一级)** | 交付序列:时间倒序一条流;交付物大行(裁决态上屏:待你验收/已接受/要改/未交付);「只看交付物」过滤;点行进抽屉(事实/关系/内容)。2026-11-22:行上「在跑」标记(判据与工作项 DAG 同源 `workRunningState`,读不到给灰点不带字)+ 抽屉 480→680(工件正文是主要读者对象) |
| **项目(列表 + 详情,2026-12-05)** | `#/projects` 列表(每行:名字 / 状态点 / 职责 / 待答·待验收徽标 / 目标摘要 / 计数;三种屏由纯函数 `features/projects/screen.ts` 判:列表 / 找不到 / 详情,「找不到」只听项目那次读的 `not_found`)→ `#/projects?project=X&section=…` 详情(页头 + 六个分段页签)。详情只取一次(`ProjectsPage` 的唯一 `useProjectDetail`),页头与分段同源 |
| 概览(分段) | 仪表盘:「现在最要紧的一件事」档位(判据不动)+ 目标 + 待你回答 + 成本汇总(`features/projects/ProjectOverview.tsx`) |
| 记录(分段) | 平台记录过滤片 + 内部协作 + 变更 + 阻塞 + 成本详单 + 文件系统(`features/projects/ProjectRecords.tsx`) |
| 工作项(分段) | `…&section=works&work=…&view=…`;一画布三视图(依赖 / 推进 / 工件关系,**缺省依赖**;`features/works/WorksSection.tsx` 的 `WorksSection`,项目是外壳给的 prop);**页面拆文件**(每文件<300行)仍未做 |
| 成员(分段) | `…&section=members&member=…`;全员并发板 + 回合回放 —— 组织内部视角,给想看过程的时刻(`features/members/MembersSection.tsx` 的 `MembersSection`) |
| 记忆 | 三段(画像/碎片/语料)分段控件不变(`features/memory/MemoryPage.tsx`) |
| 抽屉 | 三段(事实/关系/内容)与四条纪律不变,升为全局唯一详情面 |
| **关于(顶栏的 `?`;2026-12-07 企业级打磨 P3 重写)** | **给甲方的使用指南六段**:怎么开始(三步,真链接)/ 该你表态的四件事 / 怎么读屏幕(左边就是真样式)/ 词语(按地方分,默认收起)/ 已知限制(默认收起)/ 本机信息(版本 · 模型 · 数据目录 · 工作目录,读 `/api/health`)。**全页没有代码标识符**(`tests/web/about-page.test.ts` 逐条钉)。`?` 弹层 = 哪个词 / 一句话 / 多说一句(`lib/glossary.ts`);出处与判据在每条上方的注释里,不上屏 |
| **设置(顶栏图标;2026-12-08 企业级打磨 P4 重做)** | 四段在地址里(`#/settings?section=…`,四段 models / duties / feishu / general;缺省模型不写进地址),**一屏只面对一段**。模型服务**一行一条**(默认是真单选;点开才编辑),标签全是普通话;「按角色指定」两条以上才出现。**没保存的修改不许静默丢失**:改过才出保存条(不能保存的原因写在条上);换页先问离开守卫(`app/leaveGuard.ts` —— 路由的 `navigate` / `setParam` / `hashchange` 三处都问;拦下之后压一条当前页的地址,**不改写**已有的历史条目),关标签页 / 刷新由浏览器问;「放弃修改并离开」「先存再走」都真的走到刚才要去的页。重置在「通用」最末尾(不与保存挨着)。**保存设置不打断正在跑的活**(`tests/platform/settings-save-inflight.test.ts`:正在跑的会话收尾时才丢) |
| 目录现状(如实记) | **`routes/` 目录已删**(2026-12-07:五个页面文件搬进 `features/works|members|memory|about|harness/`,内容一个字没变)。设置页已在 P4 按分段拆成几个文件(外壳 `SettingsPanel.tsx` + 四段 + 表单判据 `settingsForm.ts`,仍住在 `components/settings/`)。没做的仍是**页面拆文件**(`WorksSection.tsx` 2123 行、`MembersSection.tsx` 930 行各是一个文件)。见 §6.1 |

### 4.4 空态 / 错误态 / 首启(2026-12-07,企业级打磨 P2)

三条共同的根:**读面说的必须是此刻的真话**。加载不是空、读不到不是没有、错误码不是给人读的、启动时的快照不是现在的设置。

- **空态三件套**(`EmptyState({ children, action })`,全站 26 处):是什么情况 / 以后怎么才会有 / 一个动作。
  用户在这儿**真能做点什么**的那几处,动作必须是**真链接**(记忆两段与项目列表 →「去对话 / 谈新项目」;
  工作项整段为空时,项目在进行中才给「去对话」—— 已结项的项目说了也没人接);平台自己会补上的只说
  「……之后会出现在这里」。**还在读不是空态**(「查询中…」是 `.ss-note`,不套空态的壳);
  **不说「暂无」**(词表 `UI_TERM_RULES` 的「空态的说法」)。哨兵 `tests/web/empty-states.test.ts`
  按语法树扫全部 `<EmptyState>`。
- **错误条**(`features/chat/ErrorNotice.tsx`,判据 `entities/errorDisplay.ts`):**一句话说是什么事 / 平台已经做了什么
  (并成一行,次要色)/ 你该做什么(单独一行,正文色)/ 技术细节(原话与错误码,默认折叠)**。
  供应商故障读服务端随错误事件给的结构化说明(`ProviderErrorInfo`:类别 / 状态码 / 重试次数 / 原话 /
  换到了哪家 / 下一步)—— **下一步那句是服务端说的,前端不替它编**;没有结构化说明的错误码按码给一句人话的抬头,
  `message` 原样留在行里。**抬头说过的事不在下面再说一遍**(`这一轮超时了,结果可能不完整` 只留后半句)。
  `busy` 不是故障:警示色、`role=status`。
- **首启四态**(`entities/setup.ts` 的 `setupStateOf`):`loading`(设置还没取回)/ `unreadable`(**读不到** —— 单独一屏,
  带系统原话与「重试」,**不许说成「没配」**)/ `unconfigured`(一条能用的模型都没有 —— 除设置页外显示
  「还没接上模型」与「去设置」)/ `ready`。读面错误分开记(`settingsError` / `providersError`):
  一个读面后来成功了,不许把另一个读面先前的失败擦掉。
- **顶栏读的两个读面每次现算**:`/api/health` 与 `/api/config` 按**此刻生效**的设置回答(设置里换了模型,顶栏跟着换,
  不用重启);保存设置之后前端重取一次(`savedRevision`)。连接域不再存模型与供应商 —— WS 就绪帧不带字段。
  哨兵:`tests/platform/settings-live.test.ts`(顶栏与**下一个会话**必须同时换)+ `tests/web/setup-state.test.ts`。

## 5. 视觉体系(深色科技办公)

### 5.1 锚点

**agent 组织的遥测台**:科技感来自密度、秩序、等宽数字,不来自霓虹与装饰。
避免的默认样式:纯黑+单霓虹、SaaS 圆角卡堆、全大写 eyebrow、营销页渐变。

### 5.2 token 四层(自 Multica 采纳,值见 `styles/tokens.css` + `theme.css`)

| 层 | 内容 | 落点 |
|---|---|---|
| Foundations | 表面六阶亮度阶梯(oklch 近纯灰)、文字三级、品牌单强调、语义四件套、字号阶梯(成对 size+line-height)、按钮几何四档、圆角族、间距阶梯、阴影三级 | `tokens.css` |
| Components | nav 行/按钮/输入/卡/状态色/优先级色等语义名,各带 `var(--x, 默认值)` 别名;**组件只消费语义名** | `theme.css` |
| Layout | 页边距、左栏宽(可折叠)、阅读列宽 | `tokens.css` |
| Editor Content | markdown 的 h1-h6/链接/引用/表格/**代码语法色** | `theme.css` |

关键数值纪律(深色):

- 表面六阶:`app-shell 0.155 → page-canvas 0.18 → surface 0.21 → raised 0.235 →
  hover 0.274 → selected 0.30`(oklch L,彩度 0.005-0.007 近纯灰微冷);
- 边框一律白透明发丝线(`oklch(1 0 0 / 6-10%)`),层级不靠阴影;
- 品牌单强调:工程蓝 `oklch(0.68 0.14 255)`(可点/进行中/链接);
- 状态与优先级**映射到语义色**(工作项六状态、review_state、双裁决、优先级),
  不另造色 —— `theme.css` 的 `--status-*` 是唯一映射表,替代 vocab 散落色值;
- 字号阶梯:caption 12/16 · label 13/18 · body 14/20 · body-lg 15/22 ·
  title 16/24 · title-lg 18/28 · display 24/32;
- **12px 是屏上最小的字**(2026-12-07):micro 11 那一档定义了却零处引用,各处手写 10 / 11px
  共 166 处 —— 无头浏览器走查实测 18 个页面 **1679 处**小于 12px 的字(依赖图一页 249 处)。
  现在 CSS 与 TSX 里不出现小于 12 的数字字号(`tests/web/ui-floor.test.ts` ①);
- 按钮高四档 24/28/32/36px;列表行高基准 36px;
- **24px 是最小的点击目标**:基线规则 `button, summary, [role="button"] { min-height: var(--button-height-xs) }`
  给所有按钮兜底(行内 `padding` 想写多小就多小的日子结束了);分段页签 28px、「?」入口 24×24
  —— 数值由哨兵**从样式表里读出来比**,不靠人记(`ui-floor` ②);
- **状态标签不是按钮**:`Pill`(`.ss-pill`,16px 高)只标状态。一组互斥选项(页签 / 视图切换 / 过滤片)
  一律用 `Seg`(`components/ui/primitives.tsx`,样式 `.ss-seg`):给 `hrefOf` 是真链接(每一面有自己的
  地址:可分享、可后退),不给就是按钮(只换本页看哪一面)。2026-12-07 之前六处都是拿 `Pill` 当按钮用 ——
  状态标签与可点的东西长得一样,而它是全站最小的点击目标(`ui-floor` ③④);
- **对比度是检查不是口号**:次要文字 ≥4.5:1、装饰 ≥3:1,`tests/web/theme-contrast.test.ts`
  量出来(参照 Multica `theme:check` 进 CI);
- 亮暗双主题结构先搭好(`.dark` + `color-scheme`),V2 只交付深色。

### 5.3 字体(CJK 工程,自 Multica 采纳)

- UI 栈:`system-ui + PingFang SC`(本地服务不打包网络字体);
- **等宽栈故意不列 CJK 字体**:等宽网格只对拉丁字符成立,列 CJK 是虚假的
  对齐承诺(数字/时间/token/id/代码用等宽);
- 数字一律 `font-variant-numeric: tabular-nums`;
- 中文正文行高比拉丁放宽(1.75 vs 1.625)。

### 5.5 用词:一个东西只有一个名字(2026-12-07)

走查里最伤「专业感」的不是像素,是**同一个东西有两三个名字**:项目结束叫「收口」,工件定稿叫「已采纳」,
「等你验收 / 等你回答 / 等你表态 / 等你确认」四种说法,外加 harness、排空器、忙闩、兜底这些内部代号直接上屏。

- **界面说普通话**:项目结束 = 结项(同意结项 / 先不结项 / 已结项);工件定稿 = 已定稿(≠ 验收的「已接受」);
  待你验收 / 待你回答 / 待你表态 / 待你确认;工作项(不是「环节」);轮(不是「回合」);
  平台自动派工 / 自动检查(不是「排空器 / 忙闩 / 兜底」);角色配置(不是 harness);可用工具(不是「工具面」);
  服务(不是「宿主」);五个角色只叫 业务经理 / 项目经理 / 研究员 / 工程师 / 质检。规则表 `UI_TERM_RULES`
  在 `lib/vocab.ts`,`tests/web/ui-vocabulary.test.ts` 按语法树查 JSX 文本与中文字符串(标识符与
  `"GET /api/harness"` 这类非中文串不算)。
- **服务端的出口一并换**(`ask_client` 的选项文案、`project_close` 的拒绝文案、验收端点写进
  decision 工件的答复、业务经理提示词):这些字符串会原样落到甲方眼前,只改前端等于没改。
  **文档与代码注释里的「收口」「排空器」是内部名字,不在此列** —— 改的是上屏的字,不是工程词汇。
- **空态说「还没有 / 没有」**,并说清是什么、以后怎么才会有(§4.4);不说「暂无」,不说开发者对自己说的话
  (「已读到,真没有条目」)。
- **表单的标签与取值也说普通话**(§4.3 设置一行):供应商 / 模型 / 思考深度 / 密钥 / 接口地址;档位是 关闭 / 最低 / 低 / 中 / 高。
  `Provider / Model / API Key / Base URL` 与取值名(`off / minimal`)不上屏(`tests/web/settings-page.test.ts`,带仪器自检)。
- **解释三段,出处不上屏**(§4.3 关于页一行):`?` 与关于页里的每条解释 = 哪个词 / 一句话 / 多说一句(只说跟甲方有关的后果);
  「判据落在哪个文件、数据来自哪个端点」是给读代码的人的,写在 `lib/glossary.ts` 每条上方的注释里。词表哨兵**没有欠账清单**。

### 5.4 不抄清单(领域差异,写死防止漂移)

看板(agent 自动推进,人是观察者)/ shadcn 48 组件全家桶(自建轻量原语,
仅补 kbd·skeleton·tooltip·spinner)/ 主题商店与 CSS 主题系统 / Inbox 一级页 /
多 workspace / 桌面多 tab。

## 6. 架构(低耦合高内聚)

### 6.1 目录(换骨架)

```
web/src/                       —— 现状(2026-12-07 逐目录核对)
  app/            App.tsx / AppShell.tsx(frame+页卡+左栏) / Sidebar.tsx / router.ts /
                  conversationAddress.ts(deepLink.ts 已退场)
  features/       chat(11 文件)· projects(列表 + 详情外壳 + 概览 / 记录 / 成本,8 文件)·
                  artifacts · deliverables ·
                  works(WorksSection.tsx,2123 行)· members(MembersSection.tsx,930 行)·
                  memory(MemoryPage.tsx)· about(AboutPage.tsx)· harness(HarnessManagePage.tsx)
                  ← 2026-12-07:`routes/` 整个目录搬到这里并删除,**页面区块只在 features/**
  components/     ui(DataState / Help / MetadataStrip / primitives)· shell(TopBar / HistoryRail /
                  EntityInspector)· members · settings · harness · deliverable · dashboard ·
                  relations · brand
  entities/       判据纯函数(不 import React):bmStream / conversations / deliverables /
                  projectGroups / questionScope / streamCards / turn
  lib/            api.ts(唯一认识 /api/...)· ws.ts · appSocket.ts · data.ts(取数 hooks,1453 行)·
                  glossary / vocab / orgState / dashboard / timeline / workGraph / artifactGraph /
                  relations / entityMeta / platformNotices / deliverable / knowledgeState
  shared/lib/     markdown / scroll
  stores/         connection.ts / projects.ts / conversations.ts / events.ts(跨域)/ settings.ts
  styles/         tokens.css(层1) / theme.css(层2) / globals.css(语义类)
```

**目标没变**(页面域进 `features/`、判据进 `entities/`、原语收进一处)。2026-12-07:`routes/` 已删,
页面文件全在 `features/`。**没做完的**是**拆文件**:最该拆的两处是 `features/works/WorksSection.tsx`
(2123 行)与 `lib/data.ts`(1453 行);设置页 2026-12-08(P4)已按分段拆成几个文件,仍住在 `components/settings/`。拆文件要单独一批 ——
几十份哨兵与变异脚本按路径读这些文件(`WorksSection.tsx` 一个路径就有 12 份测试 + 十几处脚本与文档引用),
拆的时候每条判据要跟着落到新文件,不是改个路径就完。

### 6.2 依赖单向规则(哨兵钉住)

```
app → features → entities → shared
stores 只被 app/features 消费;entities/stores 不 import features;shared 不 import 上层
```

现存 `stores/chat.ts ↔ lib/data.ts` 循环就此消除:WS 事件只递增 revision 的纪律保留,
revision 住 `stores/projects.ts`;取数 hooks 下放 features(页面私有)或
entities(共享判据)。
2026-12-06(领域模型重构批 4)已落地:`stores/chat.ts` 删除,「一轮」的形状搬到 `entities/turn.ts`
(判据层不再为了一个类型去 import store)。

### 6.3 store 三域(治 1691 行神经中枢)

| store | 职责 |
|---|---|
| connection | socket 单例、传输层三态(connecting/open/closed)、用量(本屏 / 本次连接)。**顶栏的模型与供应商不在这儿**(2026-12-07 起连接域不再存它们:WS 就绪帧原先带的 `modelId` / `provider` 是写死的占位,从没带过真值;顶栏读 `/api/health` 与 `/api/config`,见 §4.4) |
| projects | 项目列表、四个 revision(列表 / 当前详情 / 运行态 / 轨迹);**没有「当前项目」指针**(2026-12-06:`activeProjectIdOf` 是从当前这条对话推出来的,不是 store 里的状态) |
| conversations | 此刻打开的那条对话(`conversationId`;`null` + `draft` = 新对话草稿)、它的消息、**所有**对话的在飞轮、历史列表、send / interrupt |

`applyEvent` / 重连对账住 `stores/events.ts`(**跨域**:一条事件同时动三处)—— 只有它 import 三个域,
三个域互不 import、也都不 import 它(`tests/web/layering.test.ts`)。2026-12-06 起上表即现状。
写动作(answer/verdict/confirm/consent)改 feature 内 hooks 直调 `lib/api.ts`。

### 6.4 迁移资产(逻辑不动,只换位置/换皮)

api.ts 契约薄封装 / router.ts(与对话页的 conversationAddress.ts)/ 纯函数判据 / DataState·MetadataStrip·
Help(props 不变,按新 token 换皮)/ WS 行为语义(判据与测试随迁)/ 实体脊四纪律。

## 7. 批次与验收

| 批 | 内容 | 验收 | 现状(2026-12-07 核对) |
|---|---|---|---|
| 0 | 本设计书 + DOMAIN-MODEL 更新 + tokens/theme(旧变量名兼容别名,旧组件照常) + 对比度哨兵 + 依赖哨兵 | typecheck 0 err;tests/web 绿;视觉即刻切换(旧壳新皮) | ✅ |
| 1 | app/ 外壳(frame+页卡+左栏恒在+可折叠)+ stores 三域拆分 | 同上;左栏全路由在 | 外壳 ✅;store 三域 ✅(实际落在 2026-12-06 领域模型重构批 4) |
| 2 | features/chat(流/行动区/输入/接待);streamCards 改「完结塌缩进流、未完结进行动区」 | 同上 + 真机走检①-④状态点 | ✅(「接待态」随领域模型重构退场:裸 `#/chat` 打开最近的一条) |
| 3 | features/works 拆 8-10 文件 + 抽屉接线 | 同上;三视图判据随迁 | 部分:目录 ✅(2026-12-07 `routes/` 删除,文件在 `features/works/WorksSection.tsx`);**拆文件 ❌**(仍是 2123 行的一个文件);全局抽屉 `components/shell/EntityInspector.tsx` 已有 |
| 4 | projects/members(回放增强)/memory/settings/harness/inspector | 同上 + 真机八步走检 | 部分:projects ✅(领域模型重构批 1,`features/projects`);members / memory / harness **目录 ✅**(2026-12-07 搬进 `features/`,内容未动);settings 仍在 `components/settings/`;回放增强与八步走检 ❌ |
| 5 | 删旧目录;测试收口;AGENTS.md/HANDOFF 更新 | 全量 `npm test`(除存量 model-catalog 3 红)+ `check:design` 绿 | 部分:旧目录 `routes/` ✅ 已删;`components/members` 与 `features/members` 并存等收口 ❌ |

每批独立提交(锚点已立:`6c8448e`);任一批真机走检不顺,该处回落 v5 形态
(判据层已隔离,回落成本一个文件)。

> **2026-12-05 / 12-06:领域模型重构六批叠在这份计划之上**(项目 = 列表 + 详情;对话成为一等实体;store 三域
> 在批 4 真正拆开)。逐批做了什么、判据在哪,见 `AGENTS.md`「领域模型重构」各批那一节。
> **2026-12-06(重构批 6)**:事实底稿 `DOMAIN-MODEL.md` 已按新模型重写;本文按现状整理了 §1 / §3 / §4.3 /
> §6 / §7 —— 上面那张表的「现状」列如实记了没做完的搬迁,没有为了好看把 ❌ 写成 ✅。

## 8. 红线(测试钉住的不可协商项)

1. 「读不到 ≠ 没事」:`DataState` 四态,`unavailable` 不许渲染成空/转圈;
2. 对话面无角色名(`chat-no-persona` 哨兵);
3. 表态四状态点各有真实入口与端点对接(行动区或其展开表单);
4. 地址是唯一真相(2026-12-06 起:`decideConversationAddress` 的规则,`tests/web/conversation-address.test.ts`;
   此前的深链坐标三纪律随 `deepLink.ts` 退场);
5. interrupt `channel:"client"` 只停甲方通道;
6. 断线时发送/中断如实说「没发出去」,乐观上屏撤回;
7. 依赖方向哨兵(§6.2)与对比度哨兵(§5.2)常绿;
8. 12px 是屏上最小的字、24px 是最小的点击目标(`tests/web/ui-floor.test.ts`,数值从样式表里读出来比);
9. 状态标签(`Pill`)不当按钮用;互斥选项走 `Seg`(同上 ③④);
10. 一个东西只有一个名字(`tests/web/ui-vocabulary.test.ts`:界面词表 + 服务端出口对照);
11. 空态三件套、还在读不是空态(`tests/web/empty-states.test.ts`):说清是什么 / 以后怎么才会有 / 能做点什么的地方给真链接;
12. 错误条 = 一句话 / 平台做了什么 / 你该做什么;原话与错误码只在折叠里,抬头说过的事不再重复(`tests/web/error-display.test.ts`);
13. 读面不许发启动快照与占位:顶栏的模型与供应商每次按当前设置现算,顶栏与下一个会话必须同时换
    (`tests/platform/settings-live.test.ts`);首启四态里「读不到」与「没接上模型」是两屏(`tests/web/setup-state.test.ts`);
14. 关于页与 `?` 弹层没有代码标识符(`tests/web/about-page.test.ts`:端点 / 文件路径 / 条目 id / 内部类型名都不上屏,
    带仪器自检);词语表与关于页**照常计入**文字预算(没有豁免);
15. 没保存的修改不许静默丢失(`tests/web/settings-page.test.ts`):保存条只在改过之后出现,不能保存的原因写在条上;
    换页先问离开守卫(路由三处),拦下之后不改写历史条目;新条目带着自己的 id;表单的基准只在「自己保存成功」与
    「放弃修改」时换。保存设置**不打断正在跑的活**(`tests/platform/settings-save-inflight.test.ts`);
    主按钮自己带齐几何,不靠调用点用行内样式补(`tests/web/ui-floor.test.ts`)。
