# 一次性积分包生产 HTTP 验收

2026-12-03 23:31–23:33（北京时间），核对 `cmotionvideo.com` 上的 `37b42d8` 构建产物。发布记录对应 Cloudflare Workers 版本 `7a7b3097-bb26-40e1-93ab-394d4e601b1a`。

## Sitemap 公开页面

[生产 sitemap](https://cmotionvideo.com/sitemap.xml) 返回 HTTP 200，包含 25 个不重复的正式网址。逐个 GET，25 个网址均直达 HTTP 200，最终 URL 与 sitemap 一致。

## 定价页和静态依赖

[生产定价页](https://cmotionvideo.com/pricing) 返回 HTTP 200，显示一次性 `$9.90 / 400 credits`、`$5` 单视频，以及 Starter、Pro、Max 的六个月付和年付入口。

移除线上额外注入的 Cloudflare Web Analytics 脚本并规范 canonical 标签的自闭合写法后，线上 HTML 与构建目录 `dist/pricing/index.html` 逐字节相同，SHA-256 为 `93ab6fb2aeffacc7417256f7703d2ec3565f0267c682b66b7ffd2db433943bda`。

HTML 直接引用的五项同源脚本和样式全部返回 HTTP 200，路径与构建目录一致，响应内容逐字节相同。另核对定价页入口脚本导入的 JavaScript 模块，线上内容与构建目录一致。

| 路径 | SHA-256 |
| --- | --- |
| `/assets/motion-theme-C3Ea7eeL.css` | `fd8badb54bc699db69df5fe5b8ccb024102ade977ebe6d510f2d30755efa00c0` |
| `/assets/reference-nIcTnSrn.js` | `7a4757ff87557a3d7b4e3233e623798256e05eea4d5afe0856f352023d6dec7e` |
| `/assets/motion-theme-Cxah1mtF.js` | `dab05d4012d1483ff2ebfa80afb3f4dec0eba125ffe4badddcf46d7a5a2fb1c0` |
| `/reference-assets/_astro/Base.CXy0q1tT.css` | `d1f8c452629861028729ffcaff91aef90eb79fc7809ba17e963f2ed818104294` |
| `/reference-assets/app.js` | `ad47af11f14844ed1cc68d31ffc0db455c4a32f078c766f95da4e34d6c3bbf58` |
| `/reference-assets/fonts.css` | `2043f36e0f025cb79b1afe30e1ed28348d0b2970f4b0d51042c72548b28bc59a` |

## 计费配置

[生产 `/api/config`](https://cmotionvideo.com/api/config) 返回 HTTP 200。`creditPackEnabled`、`billingEnabled` 和 `singleVideoEnabled` 均为 `true`。

## 请求拒绝

| 请求 | HTTP | 错误代码 |
| --- | --- | --- |
| 同源且无登录 Cookie 的积分包结账 POST | 401 | `AUTH_REQUIRED` |
| 错误 `Origin` 的积分包结账 POST | 403 | `ORIGIN_REJECTED` |
| 携带无效 Stripe 签名的 webhook POST | 400 | `INVALID_SIGNATURE` |

均为预期拒绝。本轮测量范围是公开 HTTP 响应和拒绝保护，未创建账号、Checkout Session 或发起付款。


## 正式浏览器与回调验收

- 使用已有登录会话打开价格页，积分包跳转正式 Stripe，商户 claudemotionvideo，商品 Claude Motion Video 400 Credits，US$9.90，说明为一次性付款且不自动续费。
- 返回网站后余额仍 10,000。账户页购买入口复用相同未付款 Checkout，没有创建第二笔相同订单。
- 切换原 $5 单视频购买后，积分包 Checkout 被正常过期，单视频 Checkout 显示 US$5.00，原功能保留。
- Stripe 正式过期事件首次投递及手动重发均 HTTP 200；D1 对同一事件仅有一条记录。全站 6 个账号、10,120 积分、6 条积分流水、购买积分0以及原有3条单视频流水合计1均未改变。
- 本地与正式页 390px 模拟手机视口无横向溢出；价格、400分、单次说明及登录弹窗正常。不是实体手机测试。
- 未按下支付按钮，没有真实扣款。本次未做 Stripe 沙箱真实成功支付；成功入账及退款来源为自动测试验证。$5 回归结账随后在原订阅专项验收切换商品时过期。最终积分包结账已返回网站，未付款，会按 Stripe 返回的有效期自动过期。

## 迁移与版本

实现提交 `37b42d8` 已推送 `main`。发布版本 `7a7b3097-bb26-40e1-93ab-394d4e601b1a`。发布前先备份及演练旧数据库，正式 `0011_credit_packs.sql` 执行成功；旧余额和流水不变。部署保留此前已经上线但尚未提交的邮箱更新，原有未提交内容没有纳入本次提交。


## 原有订阅专项复查

本人追加要求“不要影响原来的订阅，改完也检查测试下”。2026-12-03 23:35–23:38 完成以下单独检查：

| 正式结账 | 月付 | 年付总额 | 每月积分 |
| --- | ---: | ---: | ---: |
| Starter | US$19.90 | US$166.80 | 1,500 |
| Pro | US$39.90 | US$286.80 | 3,600 |
| Max | US$79.90 | US$478.80 | 7,500 |

六个结账页面均从正式价格页实际打开，月/年周期及商品名称正确。未按下订阅按钮，切换商品会过期上一笔未付款 Checkout；最后返回积分包以结束最后一笔订阅结账。账户仍显示 No plan yet 与原 10,000 积分。

- 主线程在桌面原仓库重新运行 7 个支付/API/账本文件，95/95 通过；类型检查通过。覆盖月付和年付、原单视频、订阅发分幂等、年度逐月补分、套餐更改迟到发票、购买积分与订阅上限及退款来源。
- 独立复审再跑 5 个支付/财务文件，64/64 通过。订阅配置脚本、PLAN_CREDITS、订阅付款入账主逻辑、Portal 和静态月/年卡片与原实现逐字一致。到期取消仍为 at_period_end。
- 生产 6 个账号的 12 个原订阅字段与发布前备份零差异；未买积分包时 purchased_credits=0，新滚存公式与原公式等价。已购买积分不挤占订阅滚存上限。
- 当前生产没有已关联 subscription_id 的用户；因此未做真实续费扣款和已付订阅取消，不能把页面和自动测试说成真实续费验收。
