/**
 * 项目详情的六个分段 —— 名字只有这一处(2026-12-05,领域模型重构批 1)。
 *
 * 用户原话:「项目是有列表的,项目详情展开才会看到各个工件 交付物啥的」。
 * 分段的**闭集**在 `app/router.ts`(`PROJECT_SECTIONS` —— 地址 `?section=` 认的是它);
 * 这里只放**屏幕上叫什么**,与分段页签、各处链接上的说法共用,不许第二处再写一遍。
 */
import type { ProjectSection } from "@/app/router";

export const SECTION_LABELS: Readonly<Record<ProjectSection, string>> = {
  overview: "概览",
  works: "工作项",
  artifacts: "工件",
  deliverables: "交付物",
  members: "成员",
  records: "记录",
};
