# Deploy Before Christmas

公司圣诞晚宴小品《Deploy Before Christmas》的全场手机互动网站。

| 路径 | 给谁用 |
| --- | --- |
| `/` | 观众手机 |
| `/screen` | 宴会厅大屏（16:9，全屏浏览器） |
| `/admin` | 操作员（需口令） |

> 当前进度：**检查点 C**。全流程、三个互动、断线重连、重启恢复、Docker 部署文件、压测脚本、视觉和音效都已就位。演出当天照着 [docs/checklist.md](docs/checklist.md) 逐项确认；各项决定和已知风险见 [docs/design.md](docs/design.md)。

## 本地启动

需要 Node 24 以上和 pnpm。

```bash
pnpm install
```

**像正式环境一样跑**（一个端口同时提供页面和实时通道）：

```bash
pnpm build
```

```bash
pnpm start
```

然后打开：

- 手机页 <http://localhost:3000/>
- 大屏 <http://localhost:3000/screen>
- 控制页 <http://localhost:3000/admin>（开发口令 `xmas`）

同一 Wi-Fi 下的真机：启动日志里会打印形如 `http://192.168.x.x:3000/` 的地址，手机直接访问即可。

**开发时改前端即时生效**：

```bash
pnpm dev
```

页面走 <http://localhost:5173/>（`/screen`、`/admin` 同理），服务端改动会自动重启并从快照恢复。

想在别人排练的同时改界面，可以另起一份互不干扰的：服务端用 `PORT=3100 DATA_DIR=/tmp/dbc node server/index.ts`，前端用 `BACKEND=http://localhost:3100 DEV_PORT=5174 pnpm dev:web`。

## 大屏怎么用

打开 `/screen` 后，在页面上**点一下鼠标或按任意键**。浏览器规定页面必须先被操作过才能出声，这一下之后会响“叮叮”两声，表示声音通了。

| 按键 | 作用 |
| --- | --- |
| `F` | 进入或退出全屏 |
| `M` | 静音或恢复 |

声音只有三种，都由浏览器现场合成，没有音频文件：bug 变绿时的“叮叮”、警报、上线时的庆祝音效。只在往前推进时响，后退和刷新页面不会响。会场自己放音效的话，用 `/screen?sound=off` 打开就完全不出声。

到 `Deployed` 之后大约 9 秒，彩纸落完，画面完全静止，方便合影。

## 没有观众时怎么排练

控制页的 “Rehearsal · virtual audience” 可以注入 20 到 300 个虚拟观众。他们会自己选队、点击、投票、传 bug、充电，足够把整场从头走到尾。

## 环境变量

复制 `.env.example` 为 `.env` 后修改。

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `ADMIN_PASSWORD` | 控制页口令。`NODE_ENV=production` 时必须设置，否则拒绝启动 | 开发环境为 `xmas` |
| `PORT` | 监听端口 | `3000` |
| `PUBLIC_URL` | 大屏上显示并写进二维码的地址 | 大屏浏览器当前打开的地址 |
| `DATA_DIR` | 快照目录 | `./data` |
| `DOMAIN` | 只在用 `docker compose` 时需要：Caddy 申请证书和对外服务的域名 | 无 |

## 在真机上排查问题

手机页地址后面加参数可以看到诊断信息，方便把现象告诉开发者：

| 地址 | 作用 |
| --- | --- |
| `/?debug` | 左下角显示一行：`link:` 当前是 websocket 还是 polling，`wake:` 屏幕常亮用的是哪种方式（`native` 系统接口 / `video` 无声视频 / `none` 没有），`id:` 设备号后四位 |
| `/?debug&wake=video` | 强制用无声视频保持常亮（默认只在 iPhone 上、且系统接口不可用时才用） |
| `/?debug&wake=off` | 不保持常亮 |

注意：系统的常亮接口只在 HTTPS 下存在。用 `http://192.168.x.x:3000` 这样的局域网地址测试时，iPhone 会走无声视频，安卓不会保持常亮。

## 修改文案和时长

都在根目录的 [show.config.ts](show.config.ts)：

- `bugs`：四个 bug 的报错信息和 A / B / C 选项
- `vote.seconds`：投票时长
- `potato.rounds`：每轮传 bug 的 bug 数量和秒数
- `potato.countInMs` / `autoHopMs` / `freezeMs`：预备时间、自动跳走、最后冻结
- `charge`：充电目标的计算参数
- `hints`：控制页上每个环节的剧本提示

改完重启服务即可，不需要重新构建前端。bug 数量或传 bug 轮数变了的话，旧快照会被自动丢弃。

文案里请尽量只用英文字母、数字和常见标点。站点自带的字体只包含这些字符（为了让手机页足够小），其他字符（比如带重音的字母、箭头）会由手机自己的字体显示，能看，但样子不统一。

大屏上每个选项只占一行，超过大约 24 个字符会被截断，手机上则会自动换行。

## 外观

颜色和字体集中在 [web/src/lib/theme.css](web/src/lib/theme.css)，三个页面共用。字体文件在 [web/src/fonts](web/src/fonts)，来源、许可和重新生成的方法写在那个目录的 README 里。

约定：红色是 FAILED 和红队，绿色是 PASSED 和绿队，**金色只在最后的 DEPLOYED 出现**。手机设置了“减少动态效果”的观众不会看到抖动、闪烁和彩纸。

## 用 Docker 部署

一个容器同时提供页面和实时通道，监听一个端口。HTTPS 由前面的反向代理提供，仓库里带了一份用 Caddy 自动申请证书的例子。

前提：一台装了 Docker 的服务器，一个已经解析到这台服务器的域名，80 和 443 端口对外开放。

1. 把仓库放到服务器上，复制 `.env.example` 为 `.env`，填写 `ADMIN_PASSWORD` 和 `DOMAIN`（只写域名，不带 `https://`）。
2. 启动：

```bash
docker compose up -d --build
```

3. 打开 `https://你的域名/screen` 确认大屏能连上，二维码里的地址就是这个域名。

状态快照存在名为 `show-data` 的数据卷里，容器重启后会从上次的环节继续。改了 `show.config.ts` 之后需要重新执行上面的启动命令。

只想跑应用本身、自己另配 HTTPS 的话：

```bash
docker build -t deploy-before-christmas .
```

```bash
docker run -d --restart unless-stopped -p 3000:3000 -e ADMIN_PASSWORD=换成你的口令 -e PUBLIC_URL=https://你的域名/ -v show-data:/data deploy-before-christmas
```

> 这些 Docker 文件还没有在真正的 Docker 里构建过（开发机上没有 Docker）。Dockerfile 的每一步在 Docker 之外照做并以生产模式启动成功，但第一次部署请留出排错时间。

## 压测

对一台正在运行的服务器，模拟一屋子手机按真实时长走完整场（加入 → 点击 → 四轮投票 → 两轮传 bug → 充电 → 上线），同时模拟一部分手机中途掉线再回来。整个过程大约 3 分钟。

```bash
pnpm loadtest --url http://localhost:3000 --clients 200
```

| 参数 | 说明 | 默认 |
| --- | --- | --- |
| `--url` | 服务器地址 | `http://localhost:3000` |
| `--key` | 控制页口令 | 环境变量 `ADMIN_PASSWORD`，否则 `xmas` |
| `--clients` | 虚拟手机数量 | `200` |
| `--polling` | 只用长轮询、不升级 WebSocket 的手机比例 | `0.25` |
| `--churn` | 中途掉线再回来的手机比例（发生两次） | `0.1` |
| `--force` | 服务器上有真实手机在线时也照跑 | 关 |

**压测会重置演出状态**，不要在正式演出期间对正式服务器运行。输出包括各类消息的延迟分布和丢失数量，全部检查通过时最后一行是 `RESULT: PASS`。

在同一台电脑上跑，测的是服务器本身的余量，不包含会场网络。部署后可以从另一台电脑对正式域名跑一次，把跨网络的延迟也量出来。

## 测试

```bash
pnpm test
```

```bash
pnpm typecheck
```

`server/app.test.ts` 会真实启动服务器，用真实连接验证迟到加入、断线重连、重启恢复、限速和口令；`web/src/lib/link.test.ts` 验证手机端对“连接假死”的检测；`web/src/screen/soundcue.test.ts` 验证大屏在哪些时刻出声。

## 目录

```
show.config.ts      文案、时长、剧本提示
shared/protocol.ts  服务端和三个页面共用的消息类型
server/show.ts      演出引擎：状态机，不做任何 I/O
server/app.ts       HTTP + Socket.IO 接线、限流、快照、出错后继续运行
server/index.ts     命令行入口：读环境变量、启动、处理退出信号
server/bots.ts      排练模式的虚拟观众
web/                三个页面（Vite 多入口 + Preact）
web/src/lib/theme.css  三个页面共用的颜色和字体
web/src/fonts/      自托管的字体文件和许可
docs/checklist.md   演出前检查清单
docs/design.md      做了哪些决定、为什么、还有哪些风险
scripts/loadtest.ts 压测脚本
Dockerfile          应用镜像
docker-compose.yml  应用 + Caddy（自动 HTTPS）
deploy/Caddyfile    Caddy 配置
```
