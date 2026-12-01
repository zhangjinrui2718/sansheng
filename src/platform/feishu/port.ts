/**
 * 飞书文档 · 端口(`deliverable_publish` 工具背后的那一面)
 *
 * ── 它解决的是什么 ──────────────────────────────────────────────
 *
 * 用户裁决(2026-11-29):「交付物一定是要飞书文档,不要单独放在本地了,我在手机上
 * 也能看到……我想项目经理来操作」。项目经理的 ceiling 里**没有 `code.*`**
 * (它不跑命令)—— 所以「他操作飞书」只能是:平台替他调 `lark-cli`,并把结果核对
 * 之后记在库里。这与 `code_service` 的核对面(`codeservice/port.ts`)同一条思路:
 * **声明必须有读者** —— 模型说「我发出去了」不算数,平台读到飞书那份文档才算。
 *
 * ── 为什么是一个端口 ────────────────────────────────────────────
 *
 *   · 工具层不 spawn:依赖显式注入,测试里换成一个假端口就能把整条流程跑通
 *     (本项目里唯一能真跑的测试层是工具层,真调飞书不是测试该做的事);
 *   · 真实现要出网、要钥匙串、要几十秒 —— 那些都该被关在一个文件里
 *     (`larkCli.ts` / `docs.ts`),别漏进判定。
 *
 * ⚠️ **端口只做 I/O 与自保,不做业务判定**:「这份该不该发」「发完能不能交付」
 * 在 `runtime/dispatcher.ts` 与 `tools/deliverable.ts`,它们读的是库里的行。
 */
import type { DocHost } from "../storage/repo/deliverablePublications.js";

/** 文档服务。闭集 —— 加一家时这里与仓储层的 `DocHost` 一起改。 */
export type FeishuHost = DocHost;

/**
 * 一次飞书调用失败的原因分类。
 *
 * ⚠️ **`infra` 那几类不是模型的错**(没装 CLI / 没登录 / 断网 / 限流 / 超时):
 * 它们不该烧掉「叫醒三次」那份额度,而是让平台停下来、探通再续
 * (与 provider 刹车同一条纪律:基础设施故障不烧预算)。其余几类(参数不对 /
 * 飞书拒了)是这一轮自己能修的,照常烧。
 */
export type FeishuFailureKind =
  | "cli_missing" // 这台机器上找不到 lark-cli
  | "auth" // 没登录 / 登录过期 / 缺权限(退出码 3)
  | "network" // 连不上(退出码 4 / 5)
  | "rate_limit" // 飞书限流(99991400)
  | "timeout" // 这次调用超时被杀
  | "invalid" // 参数不合法(退出码 2)或撞上需要人工确认的高风险操作(退出码 10)
  | "api"; // 飞书返回的业务错误(退出码 1)

const INFRA_KINDS: ReadonlySet<FeishuFailureKind> = new Set<FeishuFailureKind>([
  "cli_missing", "auth", "network", "rate_limit", "timeout",
]);

/** 这次失败算不算「基础设施」—— 算的那几类不烧尝试预算、并让平台停下来等它恢复。 */
export function isInfraFailure(kind: FeishuFailureKind): boolean {
  return INFRA_KINDS.has(kind);
}

export interface FeishuFailure {
  readonly ok: false;
  readonly kind: FeishuFailureKind;
  /** 给模型 / 甲方读的一句话原因(已带处置,不是飞书原文)。 */
  readonly reason: string;
}

/** 通用结果:成功带一个值,失败带分类与原因。 */
export type FeishuResult<T> =
  | { readonly ok: true; readonly value: T }
  | FeishuFailure;

// ── 设置 ────────────────────────────────────────────────────────

export interface FeishuPolicy {
  /** 文档交付物必须先放到飞书才交付(设置页的开关;用户裁决的缺省是开)。 */
  readonly requirePublish: boolean;
  /** 「三生交付物」根文件夹的 token;空串 = 还没建(第一次发布时由平台建并记下)。 */
  readonly rootFolderToken: string;
}

// ── 健康 ────────────────────────────────────────────────────────

export type FeishuHealthState = "unknown" | "ready" | "unavailable";

/**
 * 飞书此刻通不通 —— **进程级瞬时状态,重启即清**(与 provider 刹车同一条定性)。
 *
 * ⚠️ `unknown` 是「还没探过」,**不是**「不通」也不是「通」:规则在它之下
 * 一律按「还不能发」处理(宁可这一轮不叫人,也不叫起来当场撞墙烧额度)。
 */
export interface FeishuHealth {
  readonly state: FeishuHealthState;
  readonly checkedAt: number | null;
  /** 不通的原因(`state === "unavailable"` 时才有)。 */
  readonly problem: string | null;
  /** 退避到什么时候才再探(`state === "unavailable"` 时才有)。 */
  readonly retryAt: number | null;
  /** 登录的是谁(`state === "ready"` 时才有)—— 设置页如实显示。 */
  readonly userName: string | null;
  /**
   * 第几轮故障。从「通」变成「不通」记一轮;一轮之内只播一次通知,
   * 探通之后清零。排空器靠它判「同一条要不要再播」。
   */
  readonly episode: number;
}

/** 给设置页 / 读面看的现状。`runtime` 读不到时如实是 `unavailable`,不编一个状态。 */
export interface FeishuStatusView {
  readonly runtime: "available" | "unavailable";
  readonly cliPath: string | null;
  readonly health: FeishuHealth;
  readonly policy: FeishuPolicy;
}

// ── 文件夹 ──────────────────────────────────────────────────────

export interface FolderCreated {
  readonly folderToken: string;
  readonly url: string | null;
}

// ── 发布 ────────────────────────────────────────────────────────

export interface PublishInput {
  /** 文档标题(= 交付物标题)。 */
  readonly title: string;
  /** 文件内容(UTF-8 文本)。 */
  readonly content: string;
  readonly ext: "md" | "html";
  /** 放进哪个文件夹;`null` = 云空间根目录。 */
  readonly folderToken: string | null;
}

export interface PublishedDoc {
  readonly docToken: string;
  readonly url: string;
  /** 平台在发送前做过什么(比如拆了几张过大的表)—— 如实回给模型与读面。 */
  readonly notes: readonly string[];
}

/**
 * 发布的三种结局。
 *
 * ⚠️ 第三种(`incomplete`)是**真机测出来的**:飞书导入对单张表格有约 2000 个
 * 单元格的上限,超了会把那张表**连同后面的全部内容**丢掉,而命令照样报「成功」。
 * 所以「建出来了」不等于「发好了」—— 端口读回核对之后才说 ok;没过就如实报
 * 不完整,并把那份文档改名标注,免得它在文件夹里冒充成品。
 */
export type PublishResult =
  | { readonly ok: true; readonly doc: PublishedDoc }
  | {
      readonly ok: false;
      readonly kind: "incomplete";
      readonly reason: string;
      readonly hint: string;
      readonly doc: { readonly docToken: string; readonly url: string };
    }
  | FeishuFailure;

/**
 * 一次「交付通知」—— 把交付物与它的飞书文档地址送到甲方手机上。
 *
 * ⚠️ **通知失败不许阻塞交付**:交付是**库里的一行**(交付会话 + 发布记录),
 * 消息只是这条腿的通知。发不出去时交付照旧成立(甲方在界面里照样看得到),
 * 只是他手机上没收到提醒 —— 平台如实记一笔,不假装发过。
 */
export interface DeliveryNotice {
  /** 交付物标题(一句话,别把整篇正文塞进消息)。 */
  readonly title: string;
  /** 飞书文档地址;没有(没放到飞书)时不发。 */
  readonly docUrl: string | null;
  /** 一句补充(比如「这是你要的那份成稿」)。可空。 */
  readonly note: string | null;
}

export interface FeishuDocsPort {
  readonly host: FeishuHost;
  /** 现读设置(开关 + 根文件夹)—— 改了立刻生效,不用重启。 */
  policy(): FeishuPolicy;
  health(): FeishuHealth;
  /**
   * 探一次通不通(`lark-cli whoami`)。**带有效期与退避**:刚探过就直接回缓存;
   * 不通的状态下要等退避到期才真探 —— 否则每 10 秒一趟排空都会去敲一次飞书。
   * 并发调用共用同一次在飞的探测。
   */
  probe(): Promise<FeishuHealth>;
  /**
   * 发布时撞上基础设施类失败 ⇒ 标记不通并进入退避。下一趟排空读到它就不再
   * 产生发布待办(不叫醒任何人、不烧额度),退避到期自动再探。
   */
  markUnavailable(reason: string): FeishuHealth;
  status(): FeishuStatusView;
  /** 建一个文件夹(`parentToken` 为 null = 云空间根目录)。 */
  createFolder(input: { readonly name: string; readonly parentToken: string | null }): Promise<FeishuResult<FolderCreated>>;
  /**
   * 「三生交付物」根文件夹的 token:设置里记了就用它;没记就建一个、记进设置
   * (经构造时注入的 `settings.saveRoot` —— 端口不认识设置存储,只认这个动作),
   * 下次直接复用。**不靠列目录找同名文件夹**:那需要额外的权限
   * (`space:document:retrieve`),而建文件夹只要已有的那一条。
   */
  ensureRootFolder(): Promise<FeishuResult<string>>;
  /** 把一份文件导入成飞书文档,并读回核对它是完整的。 */
  publish(input: PublishInput): Promise<PublishResult>;
  /**
   * 给甲方发一条飞书消息(交付通知)—— 「手机上能收到」的那条腿。
   *
   * 收件人 = **登录 lark-cli 的那个人**(本产品是单用户的:甲方就是这台机器的主人)。
   * 失败**不阻塞交付**,由调用方如实记账。
   */
  notifyDelivery(input: DeliveryNotice): Promise<FeishuResult<void>>;
}

/** 根文件夹的名字。设置页与文档里引用的是这一个字面量。 */
export const FEISHU_ROOT_FOLDER_NAME = "三生交付物";

/** 一份文档标题的上限。真机 300 字能进;留余量,超出的截断加省略号。 */
export const MAX_DOC_TITLE_CHARS = 200;
