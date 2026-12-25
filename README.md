# Claude Motion Video

基于文本和最多四张参考图生成 Canvas 动画，浏览器预览并导出含音乐/配音的 H.264 + AAC MP4。生成代码经服务端校验后保存在版本中；成片由用户浏览器逐帧渲染、编码，再上传到 Cloudflare R2。

## 技术栈与数据流

- React 19、TypeScript、Vite 7；Cloudflare Worker/Hono 提供同源 API。
- D1 保存用户、会话、积分流水、项目、任务、版本和 Stripe 事件；R2 保存原图、私有音频和 MP4；Cloudflare Workflows 执行生成任务。
- 工作台可用 Claude Opus 5.5、Claude Opus 5.6 或 GPT-6.3 Astra 生成、改整片或改选中的镜头。主动选择保存在当前浏览器。切换历史版本时沿用该版本的模型，不覆盖新建偏好。三种模型采用相同的积分及单次生成规则，配音独立计费。
- Worker 依据 `shared/models.ts` 校验模型。两个 Opus 版本均走 APIMart `/v1/messages`，Astra 走 `/v1/responses`。提示、原图和改稿时的上一版代码只提交到本次选定的接口。三个模型共用分镜及 Canvas 代码校验，不自动换模型或重试。未指定模型的新请求使用 `APIMART_MODEL`（默认 `claude-opus-5-5`）。
- 上传：`POST /api/assets` 校验文件后存入私有 R2；`GET /api/assets/:id` 按登录用户校验并返回原图。
- 生成：`POST /api/jobs` 校验用户、项目、素材和幂等键，在 D1 同批记账/建 job，然后创建 Workflow。Workflow 读取图片后调用 APIMart，校验生成代码并保存 `versions`；Studio 轮询 `GET /api/jobs/:id`。
- 预览：Studio 取回版本 HTML 和授权图片数据，将内容放入仅 `allow-scripts` 的 sandbox iframe。CSP 禁止网络请求，消息桥用窗口来源及随机 channel 校验。
- MP4：`src/lib/renderer.ts` 通过 Mediabunny/WebCodecs 请求 iframe 每一帧，按 30 fps 编码 H.264，并把与预览相同的混音编码为 AAC 音轨；随后 `PUT /api/projects/:id/versions/:vid/mp4` 将二进制存 R2。后端不代用户渲染视频。
- 音频：`GET/PUT /api/projects/:id/audio` 保存混音设置与 revision；`POST /api/audio/assets` 上传带 `file`、`projectId` 的私有音频；`POST /api/projects/:id/voice` 通过 APIMart `/v1/audio/speech` 生成配音。相同幂等键不会重复调用上游；失败/中断任务按原扣点流水退款。
- 计费：Stripe Checkout/Customer Portal；注册默认 0 积分、0 次免费生成，无需绑卡。保留月付/年付订阅，另提供 $5 USD 一次性购买 1 次视频生成；没有新用户绑卡试用。Webhook 签名校验后发放订阅积分或单次生成次数。

## 本地运行

要求 Node.js 24（见 `.nvmrc`）和 npm。

```sh
npm ci
npx wrangler d1 execute claudemotionvideo-db --local --file=worker/schema.sql
npm run dev
```

`npm run dev` 只启动 Vite（`127.0.0.1:5173`），并把 `/api` 代理到 `127.0.0.1:8787`。另开终端启动 Worker API：

```sh
npx wrangler dev --port 8787 --var APP_URL:http://127.0.0.1:5173
```

或者先运行 `npm run build`，再运行 `npm run preview`（Wrangler 本地托管 Worker 与 `dist` 静态文件）。若本地 D1 尚未初始化，可再次安全应用 schema：

```sh
npx wrangler d1 execute claudemotionvideo-db --local --file=worker/schema.sql
```

检查和构建：

```sh
npm run check
npm test
npm run build
```

## D1 数据模型

权威 schema 是 [`worker/schema.sql`](worker/schema.sql)。主要表：

| 表 | 用途 |
|---|---|
| `users`, `sessions`, `password_resets`, `rate_limits` | 账户、会话、重置令牌和频率限制 |
| `credit_ledger`, `purchased_credit_debits` | 不可修改的积分流水及购买积分扣款来源；触发器原子更新余额并阻止负余额 |
| `projects`, `assets`, `versions` | 项目、私有图片元数据、动画 HTML/storyboard/版本及 MP4 key |
| `audio_assets`, `project_audio`, `speech_requests` | 私有音频、项目混音设置/版本、幂等配音请求与计费状态 |
| `jobs` | 队列状态、幂等键、计费数额、版本关联 |
| `stripe_events` | 防止重复处理 Stripe webhook |

仅为全新空数据库初始化 schema：

```sh
npx wrangler d1 execute claudemotionvideo-db --local --file=worker/schema.sql
npx wrangler d1 execute claudemotionvideo-db --remote --file=worker/schema.sql
```

已有数据库不能重跑 schema 代替迁移。上线积分包前，先备份数据库并在副本演练，再执行以下迁移，最后部署 Worker：

```sh
npx wrangler d1 execute claudemotionvideo-db --remote --file=migrations/0011_credit_packs.sql
```

此迁移保留历史余额与流水，新增购买积分余额/来源，并替换余额触发器。只执行一次；执行前用 `PRAGMA table_info(users)` 确认尚无 `purchased_credits`。不要在已初始化最新版 schema 的空库重复执行。

`--remote` 会写入真实 D1；仅在目标数据库和执行窗口确认后使用。D1 binding 名称为 `DB`，R2 binding 为 `BUCKET`，Workflow binding 为 `GENERATION`，详见 `wrangler.jsonc`。

### 3D 建模内页

`/3d-model-generator` 使用独立的 Opus 5.6 文本建模流程。已有 0011 的数据库须先核对目标并在副本演练，再应用 `migrations/0012_model3d.sql` 新增任务表及索引，最后部署 Worker。全新空库已经包含新表。发布后先看匿名访问、登录、三款示例、GLB 和 360° MP4，再核对账本。不要把临时预览版本部署到生产。回退前核查在途 3D 任务，保留新表和扣款、退款流水。

- `POST /api/models3d` 接收 3–800 字符的 prompt、idempotencyKey 和可选 previousId。只可引用本人的已完成设计。相同请求复用幂等键，输入变更使用新键。工作流对每笔任务最多调用一次模型，失败按实际积分来源退回。新建和 AI 改稿各 60 分，不使用单视频券。
- `GET /api/models3d` 返回本人最近 30 次任务，`GET /api/models3d/:id` 查询单项。改稿使用保存的原始版本。服务端只保存通过结构检查的几何与材质数据。浏览器在本地改色、调整比例、生成 GLB 和 8 秒无声 MP4，不额外收费。视频导出需要支持 H.264 的 WebCodecs，预览需要 WebGL 2。
- 三款示例的原始请求与场景在 `src/lib/model3d-samples.json`。模型适合概念展示，细部可能有间隙或穿插，未验证可制造性。

### 工作台模型选择

已有 0011 的数据库无需迁移。Opus 5.6 任务预留 `version_o56_<摘要>`，Astra 任务预留 `version_g63_<摘要>`。Opus 5.5 和早期版本沿用原 ID 格式。前缀与模型的对应关系永久保留。任务成功后 API 才返回 `versionId`，客户端只使用 API 的 `model` 字段识别模型。任务号、幂等键和计费流水沿用原规则。

发布前确认项目的 APIMart 密钥允许调用三种模型。Worker、Workflow 和工作台一起发布。如需回滚，先等旧版无法识别的模型任务全部结束。保留已上线的版本前缀映射，避免把旧版无法识别的历史记录标为 Opus 5.5。`npm test` 使用模拟响应，真实调用与费用须单独验证。

## 配置密钥

真实密钥只能用于授权配置，不得显示在日志、前端代码或 Git 中。Wrangler 本地开发使用项目根目录 `.dev.vars`（该文件由 `.gitignore` 排除）；按需创建并自行填值，例如：

```dotenv
APIMART_API_KEY=本机私有值
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_PORTAL_CONFIGURATION=bpc_...
STRIPE_SINGLE_VIDEO_PRICE=price_...
STRIPE_CREDIT_PACK_PRICE=price_...
STRIPE_PRICES={"starter":{"month":"price_...","year":"price_..."},"pro":{"month":"price_...","year":"price_..."},"max":{"month":"price_...","year":"price_..."}}
```

Stripe 配置脚本会从 `.secrets/stripe-{test|live}-key` 读取私有 key，并把 Price ID、Portal 配置 ID 和 Webhook 签名密钥分别写到同目录的 JSON 文件。不要把这些文件贴入工单、日志或源码。`.env.example` 只有变量名/占位值，Worker 不会把 `VITE_*` 变量当作服务端密钥。

部署时通过 Cloudflare Dashboard 的 Worker Secrets 或 Wrangler 密钥命令注入服务端值：

```sh
npx wrangler secret put APIMART_API_KEY
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npx wrangler secret put STRIPE_PRICES
npx wrangler secret put STRIPE_PORTAL_CONFIGURATION
npx wrangler secret put STRIPE_SINGLE_VIDEO_PRICE
npx wrangler secret put STRIPE_CREDIT_PACK_PRICE
```

`STRIPE_PRICES` 是非密钥配置，但应当作为 Worker 环境变量注入且必须是完整 JSON 映射，不能暴露 Stripe secret key。也要为生产 EMAIL binding 配置发件地址/权限，否则忘记密码 API 明确返回 503，不会假称邮件已发送。

## Stripe 配置

2026-12-03 新增登录后一次性购买积分包：US$9.90 / 400 积分。正式商品 `prod_Vk630Cz7ksMc8P`、Price `price_1Uibre7UYmtkCYxVdnHvV8dt` 已配置；生产已执行 `0011_credit_packs.sql` 并部署版本 `7a7b3097-bb26-40e1-93ab-394d4e601b1a`，实现提交 `37b42d8` 已推送 main。396 项自动测试、类型检查、构建、静态资源审计和独立复审通过。实际发布及线上验收进度见 [积分包发布进度](docs/superpowers/plans/2026-12-03-credit-pack-progress.md)。

2026-10-18 晚间更新：取消新增绑卡试用，并上线 $5 USD 单次视频。正式产品为 `prod_VSqGsLmZ11cWIx`，一次性 Price 为 `price_1URuZz7UYmtkCYxVvj1nv7rN`；Price ID 是公开配置，已写入 `wrangler.jsonc`。yihao Chrome 中的 `claudemotionvideo` 商户已配置该产品及 8 项 Webhook 事件。数据库通过追加 `single_video_balances`、`single_video_ledger`、`generation_payments` 和触发器迁移，无需重建旧表。首次上线版本：`409460c4-19b0-4f05-973c-693c08a66351`。提交前独立发布目录复验：全量 328 项测试、类型检查、生产构建和静态资源审计通过；正式单次 Checkout 已验证为 US$5.00，不含订阅或自动续费，未进行真实扣款。此前的试用验收记录仅说明历史版本。

`node scripts/configure-stripe.mjs test` 或 `node scripts/configure-stripe.mjs live` 会创建/复用 Starter、Pro、Max 的月付和年付 Price，并设置 Customer Portal；脚本要求预先将相应模式的 key 存在 `.secrets/stripe-test-key` / `.secrets/stripe-live-key`。运行后将 Price ID 映射设置为 `STRIPE_PRICES`，将 `stripe-{mode}-portal.json` 的 `id` 设置为 `STRIPE_PORTAL_CONFIGURATION`，确保客户打开的是本站的订阅管理配置。脚本定义的 USD 价格为：

| 套餐 | 月付 | 年付总额 | 每月积分 |
|---|---:|---:|---:|
| Starter | $19.90 | $166.80 | 1,500 |
| Pro | $39.90 | $286.80 | 3,600 |
| Max | $79.90 | $478.80 | 7,500 |

账单/支付由 Stripe 管理；月付和年付订阅均直接付费，不再提供 3 天 / 300 积分绑卡试用。注册无需添加支付方式。一次性购买使用 `mode=payment`，不订阅、不自动续费，也不要求为未来扣款保存支付卡；付款时仍需完成正常支付。

`STRIPE_SINGLE_VIDEO_PRICE` 必须对应同一 Stripe 环境下的 USD 500 美分一次性 Price。一次购买发放 1 次独立生成次数，支持 10/15/30 秒、最多 4 张参考图和 1080p MP4 导出；新生成优先使用已购买次数。聊天修改和 AI 配音仍使用积分。失败任务退回实际扣除的次数或积分；重复回调、重复请求不会重复发放或扣除。该购买不改变用户订阅套餐。

`STRIPE_CREDIT_PACK_PRICE` 必须对应同一 Stripe 环境下、已启用的 USD 990 美分一次性 Price。登录用户每次购买获得 400 积分，可以重复购买且不自动续费。购买积分在账号存续期间不过期，不计入订阅的两倍滚存上限；消费时先用原有积分，再用购买积分。任务失败按实际扣款来源退回。价格页与账户页均有入口，独立配置未就绪时入口不可结账。原有订阅、$5 单视频和各项扣分不变。

Webhook 地址为 `https://<应用域名>/api/billing/webhook`，配置 Stripe 端点时需将签名 secret 注入 `STRIPE_WEBHOOK_SECRET`。除订阅事件外，必须监听 `checkout.session.completed`、`checkout.session.async_payment_succeeded`、`checkout.session.async_payment_failed` 和 `checkout.session.expired`；仅在服务端重新获取 Checkout 并确认已支付、商品/金额/币种/用户匹配后发放次数或购买积分。异步失败通知核验后释放当前结账等待状态；过期通知只记事件，不发放权益。

`node scripts/configure-stripe-webhook.mjs live` 会为本站创建或核对正式 Webhook；已有端点但本地缺少签名密钥时会停止，防止悄悄替换端点。受限服务端密钥需允许写入 Customers、Products、Prices、Customer Portal、Checkout Sessions、Webhook Endpoints，以及读取 Subscriptions、Invoices。生产密钥放入 Cloudflare Worker encrypted secrets；本地开发继续使用独立测试环境。

截至 2026-10-18，https://claudemotionvideo.com 已通过 Cloudflare Workers 路由上线；www 返回保留路径/查询的 301 到根域。Stripe 测试 API 已验证 Checkout、三天绑卡试用、付款发点、重复 webhook 防重和 Portal；测试订阅均已取消，无实际扣款。正式账户激活及身份验证已由持有人完成，8项权限受限密钥、6个正式Price、固定Portal配置和Webhook已接入Cloudflare encrypted secrets，生产结账已开启。正式Checkout页面验证三天绑卡试用后19.90USD/月，年付166.80USD无试用；Portal按期末取消，签名Webhook健康检查200、错误签名400。验收Checkout均已过期，未创建真实付费订阅或实际扣款；真实扣款后的Webhook交付未作生产验收。

Webhook 使用 Stripe API 版本 `2026-09-30.endive`，当前 10 项事件：`checkout.session.completed`、`checkout.session.async_payment_succeeded`、`checkout.session.async_payment_failed`、`checkout.session.expired`、`customer.subscription.created`、`customer.subscription.updated`、`customer.subscription.deleted`、`invoice.paid`、`invoice.payment_failed`、`invoice.payment_action_required`。必须使用该版本对应的 invoice parent/line price 字段；价格映射、密钥与 webhook 必须来自同一模式。正式环境不要放入测试密钥。

## 部署

### Google Search Console 与 GA4

- Google 管理账号：`cuilinhao2021@gmail.com`；GSC 使用网域资源 `sc-domain:claudemotionvideo.com`，通过 Cloudflare 根域 TXT 记录验证。保留 `google-site-verification` DNS 记录，不需要 HTML 验证标签。
- GA4 媒体资源：`Claude Motion Video`（`559448575`）；网站数据流：`Claude Motion Video Web`（`16152482999`）；衡量 ID：`G-WCHJ4QL736`。报告时区为中国时间，币种为 USD。已与上述 GSC 网域资源建立关联。
- `.env.production` 只保存公开的 `VITE_GA_MEASUREMENT_ID`，由 Vite 在构建时内嵌；它不是服务端密钥。修改后必须重新构建部署，单独设置 Worker Secret 不会改变前端。置空可停用统计。
- 只在生产构建的 HTTPS 正式域名加载 GA。首次访问及 SPA 路径切换手动发送 `page_view`，连续相同路径去重；本地开发、重置密码页和未知路径不统计。上报 URL 去掉查询参数与片段，标题来自固定页面列表，不传提示词、邮箱、项目内容或重置令牌。
- GA4 网站数据流的**增强型衡量功能保持关闭**，避免自动历史事件重复计数，以及表单、下载、站内搜索自动采集参数。代码同时设置 `send_page_view: false`，关闭 Google signals 与广告个性化。
- Sitemap：`https://claudemotionvideo.com/sitemap.xml`，包含 23 个公开页面（13 个原页面及 10 个新 SEO 页面）。Worker 为各公开页面输出对应 canonical，为工作台、重置密码和未知 HTML 页面加 `X-Robots-Tag: noindex`。

2026-10-18 已部署并验收：GSC 所有权验证成功，sitemap 显示成功并发现 13 个页面。正式站 GA 脚本返回 200，页面浏览采集返回 204；首页 → Pricing → Examples → 后退各记录一次浏览。携带测试 prompt/token 的 Studio URL 上报为不含参数的 `/studio`，直接访问重置密码页不加载 GA。部署前 19 个测试文件、161 个测试及类型检查/构建通过。对应 Cloudflare 版本 `bc6a0e69-43b8-4dfb-ad65-671a06694a78`，截图证据位于 `RECON/screenshots/gsc-*.png` 和 `RECON/screenshots/ga4-*.png`。Search Console 抓取成功不等同于全部网页已经收录。

### Cloudflare 发布

先确认 Cloudflare 登录账号、D1/R2/Workflow 绑定、邮件发送权限、APIMart key、Stripe 环境和 Price ID 映射，再执行：

```sh
npm run deploy
```

此命令先构建，再运行 `wrangler deploy`。生产已有独立设置的环境变量时使用 `npx wrangler deploy --keep-vars` 保留它们，并核对新增 Price ID。当前 `wrangler.jsonc` 声明了项目 D1/R2/Workflow 绑定、根域及 www 路由和 workers.dev；代码库内的声明并不证明自定义域路由或 Stripe 审核已完成。部署结果应在 Cloudflare Dashboard 和应用域名分别验证。

## 实际能力与限制

- 上传 PNG/JPEG/WebP，单张小于 5 MiB，每个用户最多存 200 张/累计 500 MiB；每个视频最多引用 4 张。
- 支持 10/15/30 秒、16:9/9:16/1:1。生成结果是单个 canvas 的动画代码；用户原图以完整图像像素传递，模型可缩放/裁切/移动图像，但没有自动主体分割或独立蒙版层。
- 音频：Pulse/Ambient/Uplift 三种原创合成配乐，默认 Pulse，支持关闭；可上传音乐和配音（MP3/WAV/M4A/OGG，单个最多 10 MiB、120 秒）。独立音量、配音时音乐自动降低、起止淡入淡出，长音频按视频长度裁切。
- APIMart AI 配音使用 `gpt-4o-mini-tts`，最多 600 字符，可选 Alloy/Nova/Onyx；每次成功生成扣 20 积分，失败退还。后台不自动重试上游；相同幂等键不会重复扣点。
- MP4 是客户端导出，需安全上下文与支持的 WebCodecs AVC/AAC 浏览器/设备；不支持时显示导出错误。上传大小上限 64 MiB。
- 最初静音版本的一次真实生成：10 秒 1920×1080、30 fps、H.264、5,380,655 bytes、4 shots；APIMart 单次请求约 72 秒。该记录是一次性演示，不代表服务 SLA、延迟或每次结果质量。
- 最初线上静音版本的另一次验收已完成图片上传 → Workflow → APIMart → 版本预览 → 浏览器编码 → 私有 R2：10 秒、1920×1080、30 fps、H.264、3,137,087 bytes。匿名请求成片返回 401。一次上游请求失败后已核对积分全退，随后新请求生成成功。
- 2026-10-18 音频验收：真实 APIMart 配音 7 秒、24kHz 单声道 WAV，扣点 20；浏览器混音后导出 1920×1080 / 30fps H.264 + 48kHz 双声道 AAC，5,568,623 bytes。音频平均 -20.2 dB、峰值 -2.7 dB，确认为非静音。PCM/画面严格 10 秒，AAC 编码包填充使容器显示 10.069 秒；导出不支持 AAC 的浏览器会提示错误。首页演示已使用这段音乐+AI配音样片。
- 线上音频复验：已有 V2 测试项目加载私有配音后，Chrome 导出并存回 R2 成功，MP4 3,486,434 bytes，H.264 + AAC；匿名访问音频和成片均返回 401。首页公有样片下载 SHA-256 与本地交付文件一致。
- 生成失败的任务代码会返还本次任务积分。它不构成购买订阅的通用退款承诺；购买取消/退款以当前 Stripe/应用条款与适用流程为准。
- 付款退款、拒付的积分调整目前由运营人工处理；Webhook 不会自动撤销已发积分。

更多实现记录见 [`NOTES.md`](NOTES.md)、[`TEARDOWN.md`](TEARDOWN.md)、[`CLONE_AUDIT.md`](CLONE_AUDIT.md) 和 [`REPLACE_GUIDE.md`](REPLACE_GUIDE.md)。

## 文字动画 SEO / GEO 改造

构建入口 `scripts/build-reference.mjs` 输出 15 个静态页面，包括中文版和英文版 AI 动效视频指南，并通过 `scripts/seo/` 输出两个工具页与八个效果页。现有首页模板先保留，再在构建时应用文案、metadata 和结构化数据改动；正式输出在 `dist/`，使用本地 Worker 预览，不能只看原始模板判断上线内容。工具页和效果页无需 JavaScript 即可读到正文。

- `scripts/seo/home.mjs` 从 `src/lib/content.ts` 读取真实 Starter / Max 月价，并从可见 FAQ 和步骤构建 JSON-LD。新工具页的结构化数据与可见正文使用同一份内容。
- `scripts/seo/effect-content.mjs` 保存原样提示词、社区案例、作者链接和核实过的原帖日期。相关案例与精确效果预览有明确区分。外部视频 CDN 可用性需要定期人工复核。
- `public/llms.txt` 是简版入口；`public/llms-full.txt` 在构建时从首页英文正文、八个效果说明与八条 FAQ 重新生成。第三方用户案例卡片的原始投稿不混入产品正文语料。
- `public/og/` 的 12 张 PNG 随普通构建复制到 `dist/`。更新标题后可运行 `node scripts/generate-og.mjs`；需本地 Chrome/Chromium，可用 `CHROME_PATH` 指定。脚本使用现有字体，不新增依赖，也不属于部署构建步骤。
- `public/sitemap.xml` 列出 25 个 URL；内容更新时维护对应 `lastmod`。首页、pricing、examples、effects 为 weekly，其余为 monthly。`robots.txt` 保持原样。

复验：

```sh
npm run check
npm test
npm run build
npx wrangler dev --local --port 8790 --inspector-port 9240
# 另开终端
node scripts/audit-seo.mjs http://127.0.0.1:8790
```

验收详情和外部测试限制见 [SEO 验收记录](docs/seo/acceptance.md)。Google Rich Results Test 的实际结果、Lighthouse 和 HTTP 结果分别记录，不能把 Schema.org 标记存在、搜索引擎展示资格和实际收录混为一谈。

后续维护约束：

- 不再擅自更改品牌或现有页面 slug。`Claude Motion Video` 与 Anthropic 的品牌重名风险属于产品决策，本次不处理；保留独立产品声明。
- 站点界面使用英文。AI 动效视频指南提供简体中文和英文正文，两页使用各自的 canonical 和对应的 hreflang。
- 不添加 noindex 之外的 robots meta，不更改现有允许抓取的 robots.txt。
- 不把正文放入 aria-hidden 或隐藏 div 来伪装 AI 可读内容，不编造评分、评论数或用户数。
- 合并并部署后，由负责人在 GSC 提交 sitemap、请求收录，再观察 2–4 周；本次代码交付不代替收录或排名验证。
