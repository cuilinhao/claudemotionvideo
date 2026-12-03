# 一次性积分包账本本地验收

## 实现与接口

- `worker/credits.ts` 导出 `purchasedCreditStatement(db,userId,amount,reason,key): D1PreparedStatement`。金额为正安全整数，外部流水键幂等。Checkout 履约可将该语句与事件写入放入同一 D1 batch。
- `worker/schema.sql` 和 `migrations/0011_credit_packs.sql` 维护总余额 `users.credits` 及其中的购买部分 `users.purchased_credits`。正向流水的购买部分记入 `credit_ledger.purchased_grant`。每笔扣款先用原有余额，用及购买积分时在 `purchased_credit_debits` 追加一行。余额、流水、来源分配在同一事务内变动。来源行禁止更新与删除。
- `worker/credits.ts` 的月度补分以非购买余额计算滚存上限。生成和编辑失败、`worker/audio.ts` 的配音失败均按原扣款退回两种来源，复用既有退款幂等键。配音积分不足提示包含积分包与订阅两种选项。
- 新增 `tests/backend-credit-packs-financial.test.ts`。既有 `tests/backend-audio.test.ts` 的一条测试数据插入改为显式列名。

## 本地验证

1. RED：`npm test -- tests/backend-credit-packs-financial.test.ts` 首次 10 项失败，缺购买发放接口及迁移。加入接口和默认零值列后再次运行，4 项金额校验通过，6 项仍失败。两笔购买后总额达到 835，但购买部分实际为 0、预期为 800；混合配音退款的购买部分实际为 0、预期为 12。
2. GREEN：`npm test -- tests/backend-credit-packs-financial.test.ts tests/backend-financial.test.ts tests/backend-audio.test.ts tests/backend-workflow.test.ts tests/backend-single-video.test.ts`，5 个文件、65 项通过。覆盖重复购买、滚存上限、两个并发扣款、批次回滚、跨来源退款、旧单视频及音频行为。
3. 本机 Wrangler D1 在临时目录按顺序执行当前 Git HEAD 的旧版完整 schema、旧流水、0011 迁移和新流水。迁移执行 7 条 SQL。历史净额 20，买入 400 后支出 100，实测总额 320、购买余额 320，原扣款的购买部分 80。
4. 真实 SQLite 另从同一旧版完整 schema 建立有 100 分、未退款旧任务扣 80 分的账号。迁移后调用正式账本接口买入 400，再调用两次正式 `refundJob`。最终总额 500、购买余额 400，旧任务只退回 80 分原有余额。
5. 已核对受影响的 Git 差异格式。定向生成工作流测试使用本地桩。

## 迁移与上线依赖

已有数据库先用迁移系统完整执行 0011 一次。两个新字段默认为零，保留历史流水、余额及幂等键；旧扣款无来源行时按原有积分退款。空数据库直接用更新后的 `worker/schema.sql` 初始化。0011 含两条 ADD COLUMN，不能在已初始化新版结构的库上重复执行。

部署顺序需要先完成迁移，再发布支持新账本的 Worker，最后启用积分包购买。产生购买余额后若仅回退到旧 Worker，旧版退款逻辑会丢失购买来源，旧版补分会把购买余额计入滚存上限。生产 D1、Stripe 和付费生成均未经此次本地验收操作。
