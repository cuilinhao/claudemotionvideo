# 一次性积分包前端验收

## 交付

静态定价页在现有 One-time 标签内同时显示 $5 单视频和 $9.90 积分包。积分包提供 400 积分，用于新视频、编辑和 AI 配音。购买积分不过期，无订阅和自动续费，不占订阅滚存上限。Studio 的购买链接定位至 `/pricing#credit-pack`。

React 定价页和账号余额卡也可购买积分包。访客先登录，邮件链接和 Google 登录共用 `/pricing?checkout=credit-pack`，弹窗密码登录会继续原选择。三个购买类型按各自开关检查。React 定价页和账号页在未配置时展示提示并禁用积分包按钮，静态定价页在尝试结账时提示。后端报错显示给用户，允许重试。账号余额变化时会重新读取积分记录。

## 定向行为检查

先运行积分包 UI 用例，观察到 5 项因功能未接入而失败。完成后用同一套测试验证静态页面片段定位、访客登录保护、邮件回跳参数、密码登录后继续、React 已登录回跳、失败提示及重试、配置关闭、免费账号独立购买。加上既有单视频入口和支付后余额轮询两项回归，3 个文件、7 项全部通过。

```sh
npm test -- tests/credit-pack-checkout-ui.test.tsx tests/single-video-checkout-ui.test.ts tests/checkout-balance-refresh.test.tsx
```

## 全量回归

`npm test` 通过，42 个文件、394 项。

## 类型和差异检查

`npm run check` 与 `git diff --check` 均通过。

## 验收边界

本报告记录前端工作树验证。结账、邮件发送和账户响应使用本地测试替身，浏览器尺寸、Google 授权、Stripe 实际付款及上线验收由集成记录另行核实。
