# 沙田赛日 · 在线房间多人版

香港赛马知识游戏的多人版：房主开房间，朋友各自用手机输房间码加入。
每人 **1000 虚拟金币**，共 **5 场**虚构赛事，每场 **30 秒**同时下注
（独赢 / 位置 / 连赢，注码 10/20/50/100，截止前可改注，超时算弃权），
赛后立即结算并更新排行榜，5 场后按总金额排名（同分看决策分）。

马匹、赛事与赔率全属虚构模拟，只用虚拟金币，不涉及真实投注，
不提供真实赛事贴士。理性博彩，未满 18 岁不得参与真实投注。

## 快速开始（本地）

要求 Node.js >= 18。多人/guest 模式零依赖；账号排行榜模式需要官方 `mongodb` 驱动，先 `npm install`。

```bash
cd hk-horse-racing-multiplayer
node server.mjs
```

浏览器打开 http://localhost:3000 ，填昵称创建房间，把 5 位房间码发给朋友。

可选环境变量：`PORT`（默认 3000）、`BET_SECONDS`（下注秒数，默认 30）、
`RACE_SECONDS`（比赛动画秒数，默认 8）、`SETTLE_SECONDS`（结算页停留秒数，默认 20）。

## 同一 Wi-Fi 一起玩（不用上云）

1. 在你的 Mac/电脑上运行 `node server.mjs`。
2. 查这台机器的局域网 IP：Mac 在「系统设置 → Wi-Fi → 详细信息」看 IP 地址，
   或终端运行 `ipconfig getifaddr en0`（例如 192.168.1.10）。
3. 朋友手机连同一个 Wi-Fi，浏览器打开 `http://192.168.1.10:3000`，输房间码加入。
4. 如果打不开，检查电脑防火墙是否放行 3000 端口；公司/访客 Wi-Fi 可能隔离设备，换家用网络试。

## 云部署（朋友不在同一网络时）

状态同步用 HTTP 轮询，不需要 WebSocket，所以任何能跑 Node 的平台都能部署，
也不需要自己配 HTTPS（平台通常自带）。

### Render（有免费档）

1. 把本文件夹推到一个 GitHub 仓库。
2. Render → New → Blueprint，选这个仓库，它会读 `render.yaml` 自动建服务；
   或 New → Web Service，Build Command 填 `npm install --omit=dev`，Start Command 填 `node server.mjs`。
3. 部署完成后用 Render 给的 `https://xxx.onrender.com` 地址开房间。
   注意免费档闲置会休眠，第一次打开要等几十秒唤醒。

### Railway / Fly.io

- Railway：New Project → Deploy from GitHub repo，启动命令 `node server.mjs`，
  平台会自动注入 `PORT`。
- Fly.io：装 flyctl 后在本目录 `fly launch`（检测到 Dockerfile），再 `fly deploy`。

### 自己的 VPS

```bash
# 把文件夹传到服务器后
cd hk-horse-racing-multiplayer
PORT=3000 node server.mjs        # 前台试跑
# 长期运行可用 pm2 或 systemd，例如：
npx pm2 start server.mjs --name hk-racing
```

再用 Nginx/Caddy 反向代理到 3000 端口并配 HTTPS 即可。
也可以用 Docker：`docker build -t hk-racing . && docker run -p 3000:3000 hk-racing`

## 玩法与规则

- 2–8 人（房主可 1 人先测试流程）。房主创建房间、开始比赛、进入下一场、再来一局。
- 每场先看排位卡：评分、近绩、负磅、档位、路程/场地适性、跑法、赔率与隐含胜率。
- 独赢=第一名；位置=入前三（每场 8 匹）；连赢=头两名次序不限。
- 赔率含本金；彩池约扣除 17.5%（以马会公布为准），所以乱买长期期望为负，
  要找模型胜率高于隐含胜率的价值马。赛后复盘会公开模型胜率与期望值。
- 刷新页面会自动重连回原房间原玩家（token 存在浏览器 localStorage）。

## 文件清单

- `server.mjs` — 服务端（房间/倒计时/结算/排名全在服务器判定；账号数据存 MongoDB Atlas）
- `public/index.html` — 多人房间客户端（内嵌 CSS/JS）
- `public/solo.html` — 单人同种子挑战版（`/solo?seed=`）
- `public/account.html` — 账号排行榜版（`/account`）
- `public/race3d/` — 3D 比赛画面（Three.js 本地 vendor + 马/赛场模型；
  模型以 base64 文本存放、服务器 gzip 传输，客户端解码加载）
- `package.json` — `npm start` 入口
- `Dockerfile` / `render.yaml` — 部署配置
- `test/simulate.mjs` — 3 名模拟玩家跑完 5 场的接口测试
- `qa/browser-check.mjs` + `qa/*.png` — 无头浏览器检查与截图

## 已知限制

- 房间状态只存在服务器内存里：**重启服务器会清空所有房间**，进行中的比赛无法恢复。
- 多人房间没有账号系统，昵称+房间码即可加入；知道房间码的人都能进，别把码发到公开场合。
- 防作弊只做到服务器判定结果与结算、赛前不下发真实胜率；
  比赛动画阶段名次已下发给客户端（动画需要），懂技术的人能提前看到名次，但下注已截止，不影响公平。
- 房间 2 小时无活动自动过期删除。

## 账号排行榜模式（/account）

邮箱 OTP 登录，初始 1000 虚拟金币，balance 永久保存一直 betting；
balance < 10 视为破产，自动重置 1000 且破产次数 +1。排行榜按 balance 排名
（显示历史最高、总场次、破产次数），未登录也能看。Guest/多人模式不受影响，
每局仍 reset 1000、不进榜。比赛由服务器生成与结算，客户端看不到真实胜率。

生产环境变量：

- `MONGODB_URI`（必填）— MongoDB Atlas 连接串；不设则用内存存储，仅供本地测试，重启丢数据。
  Atlas Network Access 需放行服务器出口 IP（Render 免费档无固定出口 IP，需放行 `0.0.0.0/0`）。
- `MONGODB_DB`（可选，默认 `shatian`）
- `RESEND_API_KEY`（必填）— Resend 发 OTP 邮件；不设则验证码只打服务器日志（本地开发模式）。
- `MAIL_FROM` — 已验证域名发件人，如 `沙田赛日 <otp@mail.funfin.online>`
- `OTP_SECRET` — 任意长随机串（不设则每进程随机，重启后未用验证码失效）

## 3D 比赛画面

三个入口（多人房间 / solo / account）开跑后都播同一套 3D 夜赛画面：
程序化四拍 gallop 步态（悬空收拢、支撑蹄零滑步）、黑布黄字号布贴肋部
鞍下肚带压布、骑师短镫前倾、电影镜头 + 冲线慢动作、实时名次牌。
服务器仍是唯一结算权威，画面只是表现层：每场先生成一条「真实比赛
进程」——每匹马完整的位置-时间曲线（起步反应、跑法站位、中段位置
交换、末段冲刺/力弱，参数与评分/档位/负磅/适性/赔率挂钩并带种子
波动），2D 与 3D 共用同一条曲线（`public/race3d/race-process.js`），
排位先后全程一致，实时名次牌与解说按当前真实排位生成。多人/account
由服务器生成进程后下发（所有客户端同一进程）；solo 用同种子确定性
生成（同种子挑战可复现）。曲线终点按结算名次锚定，冲线顺序与结算
严格一致；每场种子不同，领跑、超越、冲刺过程都不同，镜头组合也
随种子变化。
资源在页面一打开就立即预加载（约 2.2MB gzip 传输，底部有加载进度），
不用 importmap（旧 iOS Safari 不支持）；开跑时若未就绪会显示进度等待
（solo/account 最多 18 秒，多人等到结算截止前并压缩动画），超时/失败
才回退 2D 并在画面上提示原因，下一场自动重试。`prefers-reduced-motion`
仍播 3D（固定侧面镜头）。低端手机自动降 DPR/关阴影而非回退 2D。
三入口都有「跳过动画」。已知短板：马为阿拉伯体型（高颈扬尾）、
骑师无五官、看台无观众、直路无弯道。

## 炒股日（/stock，世界一个房）

虚构市场·虚拟资金·不是投资建议。单一全球市场，所有人同一时刻同一价格：
市场进程是「种子(日期)+服务器时间」的纯函数（真实 1 秒=交易 1 分钟，
5 分钟一交易日，含盘前/午休/收盘），冷启动不丢市场。24 只虚构股票，
新闻事件驱动价格，涨跌停 ±15%，手续费 0.05%，交易服务端校验防改价。
游客可直接玩（资产存本机）；email OTP 注册（与赛马共用账号）后资产
持久保存进 `stock_accounts` 集合，游客资产衔接为起点（上限 120,000 防刷），
资产跌破 1,000 破产重置 100,000 并计数。
排行榜双榜：总榜按总资产，赛季榜按周收益率（周一重置起点快照，称号
股神/高手/韭菜王等），含 AI 散户陪跑（🤖 标注）。
好友邀请：`/stock?invite=<code>`，好友注册后双方各得 5,000 虚拟金，
每人最多奖励 20 位好友，自邀/重复登录不发奖。
API：`GET /api/stock/market`、`GET /api/stock/leaderboard?type=total|season`、
`GET /api/stock/me`、`POST /api/stock/init`、`POST /api/stock/trade`。
测试：`node test/stock.mjs`、`node qa/stock-check.mjs`。
已知短板：无做空/杠杆/限价单；AI 散户为陪跑曲线非真实对手；
赛季起点为本周首次打开时快照。

## 老板模拟器·KPI竞技场（/boss，世界一个房·异步竞技）

与炒股日/沙田赛日共用 email OTP 账户，老板数据独立 `boss_accounts` 集合。
规则：开局锁定一个王牌员工，整局只能鞭策他；鞭策 KPI +16~26+能力、压力大涨
（满 100 崩溃 KPI 腰斩），请奶茶压力 -30/KPI +3，保护 24 小时内挡一次攻击；
使绊子目标 KPI -12~20（25% 被抓反扣 6~12），抢 KPI 偷 8~14。异步竞技：
行动力上限 6、每 2 小时恢复 1 点，压力每小时衰减 1，同目标攻击冷却 4 小时，
离线被攻击上线看日志可反击，全部服务端记账防刷。7 个 AI 老板陪跑（🤖 标注，
存库懒推进、种子确定性，冷启动不丢进程）。双榜：总榜按王牌 KPI，赛季榜按
周 KPI 增量（周一重置，称号卷王/摸鱼王/背锅侠）。好友邀请 `/boss?invite=<code>`
与炒股日同一邀请码，好友注册建老板后双方各得 ¥5,000 公司现金（每人最多 20 位）。
游客可试玩 AI 对手版（10 个工作日），试玩 KPI 折算起始加成上限 +10。
API：`GET /api/boss/leaderboard?type=total|season`、`GET /api/boss/me`、
`POST /api/boss/init`、`POST /api/boss/act`。
测试：`node test/boss.mjs`、`node qa/boss-check.mjs`。
已知短板：读写非事务并发下极端情况可能覆盖；AI 为陪跑对手非真人；
赛季起点为本周首次行动时快照。
