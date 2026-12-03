# 积分包发布进度

- 本人已授权直接操作 Stripe，测试通过后提交 GitHub 并上线。按成本核算采用 $9.90 / 400 积分，需要登录，可重复购买，不自动续费；保留旧套餐与扣分。
- 原目录 /Users/pgy/Desktop/claudemotionvideo，隔离目录 /Users/pgy/.codex/worktrees/cmv-credit-pack/claudemotionvideo。原有变更快照 /tmp/cmv-credit-pack-existing-20261203.patch，821 文件 SHA256 基线 /tmp/cmv-credit-pack-baseline-20261203.json。
- 账本、支付、前端全部完成。2026-12-03 23:28 全量 42 文件 / 396 项通过，类型检查、生产构建、1265 静态资源引用审计通过；独立复审 82 项通过，无阻断。
- 本地桌面与 390px 手机定价页实测通过：金额、积分、购买按钮、匿名登录弹窗和无横向溢出。
- 正式 Stripe 商品 prod_Vk630Cz7ksMc8P / Price price_1Uibre7UYmtkCYxVdnHvV8dt 已创建，USD 990 美分，一次性。现有 webhook we_1URquV7UYmtkCYxVrrsvpV92 已确认 10 项事件，含异步失败与过期；API 版本 2026-09-30.endive。没有扩大密钥权限。
- 生产数据库备份、Time Travel 恢复点及 SQLite 副本迁移演练完成；20 张旧表行数、6 账号合计 10,120 积分与原支付流水不变，完整性与约束通过。备份保存在原仓 RECON/private/credit-pack-20261203，Git 忽略，权限 0700/0600。
- 当前尚未执行生产迁移、Git 提交推送和部署。下一步按文件基线同步、隔离原有邮箱/SEO改动提交，执行 0011 并部署 --keep-vars，正式域验证购买入口、未付款结账和回调。
- 成本证据与建议依据见个人助理工作区 工作/ClaudeMotionVideo/积分包成本与定价-2026-12-03.md。历史新生成约 $0.114488、修改约 $0.100702；定价压力测算含手续费和预留，不代表净利润保证。
