# 沙田赛日 · 在线房间多人版

香港赛马知识游戏的多人版：房主开房间，朋友各自用手机输房间码加入。
每人 **1000 虚拟金币**，共 **5 场**虚构赛事，每场 **30 秒**同时下注
（独赢 / 位置 / 连赢，注码 10/20/50/100，截止前可改注，超时算弃权），
赛后立即结算并更新排行榜，5 场后按总金额排名（同分看决策分）。

马匹、赛事与赔率全属虚构模拟，只用虚拟金币，不涉及真实投注，
不提供真实赛事贴士。理性博彩，未满 18 岁不得参与真实投注。

## 快速开始（本地）

要求 Node.js >= 18，无任何 npm 依赖，无需构建。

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
   或 New → Web Service，Build Command 填 `true`，Start Command 填 `node server.mjs`。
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

- `server.mjs` — 服务端（Node 内置模块，零依赖，房间/倒计时/结算/排名全在服务器判定）
- `public/index.html` — 手机客户端（单文件，内嵌 CSS/JS）
- `package.json` — `npm start` 入口
- `Dockerfile` / `render.yaml` — 部署配置
- `test/simulate.mjs` — 3 名模拟玩家跑完 5 场的接口测试
- `qa/browser-check.mjs` + `qa/*.png` — 无头浏览器检查与截图

## 已知限制

- 房间状态只存在服务器内存里：**重启服务器会清空所有房间**，进行中的比赛无法恢复。
- 没有账号系统，昵称+房间码即可加入；知道房间码的人都能进，别把码发到公开场合。
- 防作弊只做到服务器判定结果与结算、赛前不下发真实胜率；
  比赛动画阶段名次已下发给客户端（动画需要），懂技术的人能提前看到名次，但下注已截止，不影响公平。
- 房间 2 小时无活动自动过期删除。
