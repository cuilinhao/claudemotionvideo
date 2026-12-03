# 一次性积分包实施计划

> **For agentic workers:** 使用 superpowers:subagent-driven-development 执行；按文件边界并行实现，再独立审查整体验证。

**Goal:** 完成可审阅的登录后 USD 9.90 / 400 积分包本地实现。
**Architecture:** 复用登录、Stripe 一次性支付及总积分余额，独立追踪购买积分及退款来源。
**Tech Stack:** TypeScript、Hono、D1 SQLite、Stripe、React、Vitest。
**Spec:** ../specs/2026-12-03-credit-pack-design.md

## 全局约束

采用 USD 9.90 / 400 积分；保留原订阅与 $5 单视频，现有扣分不改。用户已明确授权直接配置 Stripe、测试后提交推送 GitHub 并上线，详见发布进度记录。原有未提交内容保留。不得输出密钥、提交无关变更或创建付费生成。

## 审查重点

跨支付种类的 Checkout 复用和切换；重复异步回调只加一次；购买余额不影响月/年补分；并发扣点后失败按原来源恢复；登录回调与两个 Pricing 实现保持一致。

### Task 1: 购买积分账本与迁移

文件：worker/schema.sql、worker/credits.ts、worker/audio.ts、migrations/0011_credit_packs.sql、tests/backend-credit-packs-financial.test.ts，必要时调整仅与账本结构相关的旧测试。
接口：导出 `purchasedCreditStatement(db,userId,amount,reason,key): D1PreparedStatement`。`users.purchased_credits` 为总余额中购买部分；`users.credits` 仍是可用总额。所有扣款自动先用订阅/其他既有积分，再用购买积分；记录来源，以便失败退款还原。月补分以 `credits-purchased_credits` 计算上限。新旧数据库迁移一致、历史余额分类为既有非购买积分。
- [ ] 先写真实 SQLite 行为测试并观察失败。
- [ ] 实现迁移、触发器和退款来源；保持旧扣分规则。
- [ ] 定向财务/音频/工作流测试通过。

### Task 2: Stripe 积分包与 API

文件：worker/billing.ts、worker/app.ts、worker/types.ts、tests/backend-credit-pack-checkout.test.ts、tests/backend-credit-pack-billing.test.ts；可新增 scripts/configure-credit-pack.mjs，仅准备不执行远端创建。
接口：`creditPackEnabled(env)`、`createCreditPackCheckout(env,user)`；Env `STRIPE_CREDIT_PACK_PRICE`；公共配置 `creditPackEnabled`；POST `/api/billing/checkout-credit-pack`。调用 Task 1 的 purchasedCreditStatement。年补分的上限改为排除 purchased_credits。
- [ ] 先写付款、登录、幂等、安全拒绝及跨支付状态测试并观察失败。
- [ ] 创建与履约流程固定990美分、400分，完整验证 Stripe canonical state。
- [ ] 定向支付/API测试通过，既有订阅和单次支付通过。

### Task 3: 购买入口

文件：src/lib/api.ts、src/App.tsx、src/reference-main.tsx、src/Marketing.tsx、src/AccountPage.tsx、src/Studio.tsx、reference/pages/pricing/index.html、需要的局部样式、tests/credit-pack-checkout-ui.test.tsx。
接口：`api.checkoutCreditPack()`、`creditPackEnabled`；静态按钮 `data-checkout="credit-pack"`，回调 `/pricing?checkout=credit-pack`，片段 `#credit-pack`。
- [ ] 为登录/未登录、独立配置开关、错误提示写行为测试并观察失败。
- [ ] 新增400分卡片与账号购买，更新只订阅可用的过时提示，保留原有布局和功能。
- [ ] 定向界面测试与类型检查通过。

### Task 4: 集成、审核与交付

- [ ] 审查三部分改动，必要的整合由主线程执行。
- [ ] 全量测试、类型检查、构建、静态资源审计及本地手机/桌面页面检查。
- [ ] 对比原目录初始文件哈希，仅同步本任务改动回用户指定目录。
- [ ] 保存成本核算、验证结果及生产未操作边界，交付具体待上线方案。
