/**
 * 平台测试里「按对话发话 / 停止」要的对话 id(领域模型重构批 4 · 2026-12-06)。
 *
 * 协议里只剩 `{ conversationId }` 一种发话 / 中断形状 —— 批 3 到批 4 之间那个按项目的
 * 过渡形状(`{ projectId, sessionId? }`)已经删了。原来写 `send { projectId: "p1" }` 的用例
 * 说的都是「发到这个项目的**项目对话**」,落点一直是 `ensureMainSession`(惰性建、按 `kind` 认)
 * —— 这里原样把它换成 id,落点不另写一份判据。
 *
 * 没挂项目的对话没有「哪一条」可推:用例要么 `conversationId: null`(服务端跟着第一句话建),
 * 要么自己 `createConversation` 之后按 id 发。
 */
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { ensureMainSession } from "../../src/platform/transport/hub.js";

/** 这个项目的项目对话是哪一条(还没有就惰性建出 —— 与枢纽、宿主用的是同一个函数)。 */
export function projectConversationId(db: Database.Database, projectId: string, at = Date.now()): string {
  return ensureMainSession(db, projectId, at, (p) => `${p}_${randomUUID()}`);
}
