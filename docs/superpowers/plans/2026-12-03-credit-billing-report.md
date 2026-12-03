# 一次性积分包支付与 API 验证

## 接口与入账

- `GET /api/config` 和 `GET /api/me` 返回独立的 `creditPackEnabled`。积分包入口取决于 `STRIPE_CREDIT_PACK_PRICE`、Stripe API 密钥和 webhook 签名密钥。
- `POST /api/billing/checkout-credit-pack` 复用登录、同源检查、每账号每分钟 10 次的支付限速和结账租约。Stripe `mode=payment`，复用账号的 Customer，金额由服务端固定为 USD 9.90。创建前查验 Price 已启用、币种 USD、单次计费和单价 990 美分，且 Checkout 只传一件商品。
- 收到签名通过的 `checkout.session.completed` 或 `checkout.session.async_payment_succeeded` 后，按会话 ID 回读 Stripe。会话已完成且已付、用户和 Customer 匹配、Price 行唯一且数量及单价正确时，同一个 D1 批次记录事件、加 400 购买积分并解除该笔结账的等待状态。账本使用 `checkout:<sessionId>` 去重。年付每月补分以 `credits - purchased_credits` 计算上限。
- 同产品的有效结账链接可复用。切换产品时结束上一笔未完成的 Checkout。收到签名通过的 `checkout.session.async_payment_failed` 后，回读 Stripe 确认为已完成、未付款且当前会话归属同一用户和 Customer，账本也未入账时，才解除等待。该流程使用 Checkout Sessions API，现有 Stripe 受限密钥无需增加 PaymentIntents 读取权限。完成入账后可以再次购买。

## RED

`npm test -- tests/backend-credit-pack-checkout.test.ts tests/backend-credit-pack-billing.test.ts`

实现前 34 项中 17 项失败，17 项通过。已登录请求返回 404，公开配置缺少 `creditPackEnabled`，有效回调未增加 400 分，年付滚存未体现购买积分。登录与 Origin 检查在原有中间件中已生效。

## GREEN

`npm test -- tests/backend-credit-pack-checkout.test.ts tests/backend-credit-pack-billing.test.ts tests/backend-checkout.test.ts tests/backend-billing.test.ts tests/backend-single-video.test.ts tests/backend-api.test.ts`

6 个测试文件、83 项通过。覆盖固定金额、并发租约、异步支付、错账号和错商品拒绝、账本事务回滚、重复事件去重和再次购买。同一次测试包含原订阅、单视频和 API 回归。

`npm run check` 通过。`git diff --check` 通过。

## 集成快照

首次全量 `npm test` 在 UI 开发期间运行，42 个测试文件中 41 个通过，392 项通过、2 项失败。失败项为 `preserves the static Pricing pack through sign-in and opens checkout without a subscription` 和 `passes the React Pricing choice to email sign-in without starting guest checkout`，两项均报 jsdom 缺少 `HTMLDialogElement.showModal`。前端测试环境调整后，最终全量通过。

## 异步付款失败回归

在旧实现上运行 `npm test -- tests/backend-credit-pack-checkout.test.ts tests/backend-credit-pack-billing.test.ts`，36 项中 1 项失败，签名失败通知到达后，下一笔结账仍返回 409。改用签名事件后，支付与 API 定向回归 85 项通过，`npm test` 全量 42 个文件、396 项通过。`npm run check`、`node --check scripts/configure-stripe-webhook.mjs`、`git diff --check` 通过。

## 上线配置

启用购买入口前，先应用购买余额迁移，再配置 990 美分 USD 的一次性 Stripe Price，并核对现有 endpoint 订阅上述两类成功事件及异步失败事件。仓库的 `scripts/configure-stripe-webhook.mjs` 已包含这三类事件。更换 Price 前应处理旧 Price 仍在付款或等待入账的会话，Worker 按配置中的 Price ID 验货。本报告的支付验证使用测试模拟。 [Stripe Checkout 入账指南](https://docs.stripe.com/checkout/fulfillment.md?ui=full-page) · [Stripe Price 对象](https://docs.stripe.com/api/prices/object)
