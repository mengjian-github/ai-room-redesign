# Site memory

<!-- site-memory/1 -->

What this site's agents (the engineer, its repairs, the designer and the maker) decided and learned, so a mistake fixed once stays fixed.
Every build, repair and design run reads it first. It is your file: edit, add or delete any line, and add sections of your own.
One line per entry: `- date · what — why: reason (from where)`.
An owner decision that relays your words reads `- date · intent — owner's words: "…" — examples, not rules: … — why: …`: your words kept verbatim, the intent in one sentence, and what you named only as an example.

## Owner decisions
- 2026-12-16 · 保留教程、套餐真实状态以及其他功能、SEO、用户数据、登录、分析、销售状态、价格和额度，本轮只生成预览等待人工验收，不发布。 — owner's words: "保留教程与套餐真实状态。 保留其他功能、SEO、用户数据、登录、分析、销售状态、价格和额度。检查桌面、手机和实际结果。只生成预览，等待人工验收，不发布，不调整自动化。" — why: 操作者要求这次只做修复预览，其余一切保持原样等人工检查。 (from owner)

## Never do
_(none yet)_

## Product decisions
_(none yet)_

## Open issues
_(none yet)_

## Lessons
- 2026-12-15 · 本站（Room Redesign AI）设计阶段收尾时站长 Cloudflare 浏览器持续不可用（cloud_browser_held），render_draft 无法出图；首页草稿以「空态/ready/recolor 三态 + data-state CSS 切换」形式保存并通过源码自检，构建阶段必须先渲染验证该草稿再交付。 — why: 连续三个回合 render_draft 被同一环境错误阻断；草稿源码层 self_check 通过（nothing found），但视觉测量（measured_broken）从未运行，渲染验证不能跳过。 (from run_3c9b8b8f-7dc-design)
