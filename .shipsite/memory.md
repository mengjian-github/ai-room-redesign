# Site memory

<!-- site-memory/1 -->

What this site's agents (the engineer, its repairs, the designer and the maker) decided and learned, so a mistake fixed once stays fixed.
Every build, repair and design run reads it first. It is your file: edit, add or delete any line, and add sections of your own.
One line per entry: `- date · what — why: reason (from where)`.
An owner decision that relays your words reads `- date · intent — owner's words: "…" — examples, not rules: … — why: …`: your words kept verbatim, the intent in one sentence, and what you named only as an example.

## Owner decisions
- 2026-12-21 · Fix the heading hierarchy and return-flow of the /change-wall-color-in-photo/ guide only, adding a visible h1 and short tool entry while preserving all existing anchors, TOC, demos and anonymous local export. — owner's words: "仅修 /change-wall-color-in-photo/ 新指南的层级与回流。保留所有原锚点、目录、演示与匿名本地导出。 仅做上述增量，保留已有增长、登录、支付、价格、数据和业务逻辑，不改后台、部署或统计。" — examples, not rules: Select and refine the wall; /wall-color-visualizer/; /ai-room-restyling/ — why: The page lost its topic heading and the operator wants a scoped increment, not a rework of the rest of the site. (from owner)
- 2026-12-21 · Verify this fix at 320, 390 and 1440 widths for real navigation jumps, a single main heading and image download before releasing. — owner's words: "核 320、390、1440 宽实际跳转、单一主标题和图片下载。" — why: The operator wants the increment proven on actual viewport widths and the page's core actions before it ships. (from owner)
- 2026-12-17 · 将已准备的改版提案生成预览并等待验收；预览中，大图缩小时需明确实际导出尺寸，同时保留原图裁剪与恢复能力，范围外的功能及其他改动保持不变。 — owner's words: "请将已准备的改版提案生成待验收的预览。大图缩小时明确实际导出尺寸，保持原图裁剪与恢复能力。 保留范围外的功能、付费、SEO、统计、后端、数据及其他改动。预览等待验收。" — why: 操作者希望先验收这次定向改版，并确保新预览不破坏现有的图像处理能力和未纳入本轮范围的功能。 (from owner)
- 2026-12-16 · 将已准备的《Room Redesign AI》提案生成待验收的改版预览，保留顺手的画布和选色工具，提前展示真实房间改色效果，说明整屋服务的实际状态并优先提供可用入口；保留已有统计、导出及其他功能和数据，统一桌面首屏的主操作与视觉层级，并兼顾宽屏、笔记本和手机，使结果清晰可见，同时保留登录、隐私说明、真实价格与套餐、SEO、已有改动和自动化设置；仅预览，人工验收后再上线。 — owner's words: "请将这份已准备的提案生成待验收的改版预览。保留操作顺手的画布和选色工具，提前展示真实房间改色效果，说明整屋服务实际状态并优先给出可用入口。保留已有统计和导出功能。桌面首屏突出当前唯一主操作，统一对齐、间距、层级与控件样式。兼顾宽屏、笔记本和手机，确保结果清晰可见。保留其他功能、原有数据、统计、登录、隐私说明、价格和套餐真实状态、SEO、已有改动与自动化设置。只预览，等人工验收后再上线。" — why: 这是针对 Room Redesign AI 当前改版预览、功能保留、布局与上线流程的具体要求。 (from owner)
- 2026-12-16 · 先只生成预览等待人工验收，不发布，也不调整自动化流程。 — owner's words: "只生成预览，等待人工验收，不发布，不调整自动化。" — why: 操作员要求本轮以预览交付，由人来验收后再决定发布。 (from owner)
- 2026-12-16 · 保留教程、套餐真实状态，以及现有功能、SEO、用户数据、登录、分析、销售状态、价格和额度，不在本轮改动。 — owner's words: "保留教程与套餐真实状态。 保留其他功能、SEO、用户数据、登录、分析、销售状态、价格和额度。" — why: 本轮只修列出的预览问题，其余一切保持原样。 (from owner)
- 2026-12-16 · Room Redesign AI keeps a visitor Google sign-in requirement on every edition including the free one: a visible working Sign in with Google and sign-out with the full auth routes in the site's own Worker, same-origin call — owner's words: "Owner explicitly requires visitor Google login on this site including the free edition. Keep anonymous free use fully local with no paid requests." — examples, not rules: /api/auth/config; /api/auth/me; /api/auth/google/start; /api/auth/google/callback — why: The owner explicitly requires Google login on this site, and the free-first backend had shipped with the account flow omitted. (from owner)
- 2026-12-16 · The existing user IDs and sessions on this site are preserved through the auth restore, and plans, payment settings and the main tool are left unchanged. — owner's words: "Preserve existing user IDs and sessions. ... Do not change plans, payment settings or the main tool." — why: The remark scopes the change to restoring the missing account flow without touching anything else. (from owner)
- 2026-12-16 · 保留教程、套餐真实状态以及其他功能、SEO、用户数据、登录、分析、销售状态、价格和额度，本轮只生成预览等待人工验收，不发布。 — owner's words: "保留教程与套餐真实状态。 保留其他功能、SEO、用户数据、登录、分析、销售状态、价格和额度。检查桌面、手机和实际结果。只生成预览，等待人工验收，不发布，不调整自动化。" — why: 操作者要求这次只做修复预览，其余一切保持原样等人工检查。 (from owner)

## Never do
_(none yet)_

## Product decisions
_(none yet)_

## Open issues
- 2027-01-01 · Intro-pricing checkout is broken: GET /api/pay/checkout?plan=restyle&period=month returns 502 provider_error on ver_52bb36df-693, while plan=studio and restyle with intro=0 redirect to Stripe fine. Cause in backend/provi — why: Blocks every release of the site until fixed; next repair round should apply this exact fix rather than re-diagnose. (from dijiang:turn_2379ef3fd517424db91d)
- 2027-01-01 · trial_task production measurement is implemented server-only in backend/trial-task.mjs (row id evs_+16 hex SHA-256 of ["trial_task",projectId,stableJobId], INSERT OR IGNORE into shipsite_events, /api/_site/events rejects — why: task instruction: if no trustworthy settlement, report the gap without inventing records. (from run_406ac35a-ab6)
- 2026-12-30 · QA keeps finding: route-1:jtbd-e2e-failed:file-transform,image-generation:ai-room-restyling:sample:gate-before-anything:tool_primary_action_no_terminal_state: after clicking this surface's primary action its data-state s — why: it blocked 2 QA rounds; fix its cause, and check an earlier fix did not bring it back [seen 2×] (from run_05c6b326-495)

## Lessons
- 2026-12-16 · Testing dist/ with a static server (npx serve) shows a 404 for POST /api/_site/events — that is the analytics kit's Worker-only route (backend/api.mjs handleEvent), not a site defect; verify /api routes against the Worke — why: Repair run strat-2026-12-16: two console 404s per load on static serve traced to this route; the Worker implements it and backend probes pass. (from run_6a2738a5-689)
- 2026-12-15 · 本站（Room Redesign AI）设计阶段收尾时站长 Cloudflare 浏览器持续不可用（cloud_browser_held），render_draft 无法出图；首页草稿以「空态/ready/recolor 三态 + data-state CSS 切换」形式保存并通过源码自检，构建阶段必须先渲染验证该草稿再交付。 — why: 连续三个回合 render_draft 被同一环境错误阻断；草稿源码层 self_check 通过（nothing found），但视觉测量（measured_broken）从未运行，渲染验证不能跳过。 (from run_3c9b8b8f-7dc-design)
