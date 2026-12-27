# 习概1722题 · 网页版

把 Reps App「刷题」模块完整复刻到浏览器里，面向 iOS 等不方便安装 Android 包的同学：
**背题模式（看答案 / 答题） / 模拟考试 / 错题重练 / 收藏练习 / 自定义组卷（题型配额、顺序/随机、倒计时） / 错题本 / 收藏 / 笔记 / 历史 / 学习备份导出导入**。
前端仍是静态站点（HTML + CSS + 原生 ES Modules，无构建步骤、无第三方依赖）。专供单人使用的云备份通过私人链接接入，无登录页和确认弹窗；每台设备首次打开同一个专属链接后，直接访问原网址即可自动同步同一份学习记录。

- 线上地址：<https://test.caeamer.com/>
- 仓库：<https://github.com/coderirse/xigai-web>（GitHub Pages）

## 目录

```
index.html              页面骨架
css/app.css             Material 3 靛蓝色板（浅/深跟随系统），移动端优先
js/app.js               路由、视图与交互（刷题/错题/收藏/历史/配置/结果/弹层/备份）
js/engine.js            判分 / 错题本规则 / 组卷 / 时间格式（对应 App 的 Grading、WrongBookRules、PaperBuilder、TimeFormat）
js/store.js             localStorage 学习记录、备份导入导出与校验
js/cloud-sync.js        私人链接、自动同步、断网补传和版本冲突重试
js/sync-merge.js        三方合并学习记录及跨设备练习标识
server/sync-server.mjs  独立私人云备份 HTTP 服务（Node.js，无外部依赖）
server/xigai-sync.service  ECS systemd 服务
js/icons.js             内联 SVG 图标
data/bank.json          站点直接加载的题库（1722 题；源 CSV 不进仓库）
assets/                 图标
tools/build-bank.mjs    从源 CSV 校验并编译 data/bank.json
tools/serve.mjs         本地预览静态服务器
tools/test-logic.mjs    纯逻辑 + 题库完整性自测
```

## 本地预览

```bash
node tools/serve.mjs 4173
# 打开 http://127.0.0.1:4173/
```

页面用 ES Modules，需经 HTTP(S) 访问；直接双击 `index.html`（file://）不可用。

## 更新题库

```bash
node tools/build-bank.mjs --csv "D:/.../习概1722题.csv" --name "习概1722题"
```

脚本校验 CSV（题型、答案、题号唯一、选项完整）并重写 `data/bank.json`（当前 1722 题：单选 641 / 多选 610 / 判断 471），提交后所有访客刷新即用。明文 CSV 不进仓库。

## 访问与内容保护

- 站点是**公开静态页**，没有口令门禁，只靠“链接不公开传播”控制访问范围；页面带 `noindex, nofollow`，避免被搜索引擎收录。
- `data/bank.json` 是公开可下载的题库数据文件，任何拿到链接的人都能看到题库内容（包括直接打开该 JSON）。
- 错题、收藏、笔记、刷题进度、历史、每模式上次配置仍即时保存到浏览器 `localStorage`（`xigai.state.v1`）。使用专属链接后，已有本机数据自动与私人云端副本合并，之后每次修改自动备份，断网保留本地并在联网后补传。设备间共享同一份记录，服务端版本冲突使用三方合并，独立创建的练习不会因编号相同而互相覆盖。
- 专属链接的密钥位于 URL fragment，首次打开会存到当前浏览器并移除地址栏中的密钥。通过 HTTPS Bearer 鉴权访问私人云备份接口，服务端保存密钥 SHA-256 和学习记录的原子快照，Git 仓库、普通网址及备份文件中不包含密钥。专属链接仅给指定使用者；未曾使用该链接的访客只能本地刷题。
- 「更多 → 导出学习备份 / 导入学习备份」用 JSON 文件迁移或备份**学习记录**（不含题库内容）；连接私人云备份时，确认导入或清除会同步覆盖或清空共享云端记录。
- 错题本规则与 App 一致：答错收录；错题重练（或本次练习为错题重练）连续答对 2 次自动掌握；其他模式答对不影响错题本。
- 交卷才进历史；未交卷退出会询问「交卷存入历史 / 保存进度退出」，下次打开弹出「继续刷题？」可续做或重新开始。

## 测试

```bash
node tools/test-logic.mjs   # 判分/规则/组卷/备份/题库完整性
node tools/test-cloud-sync.mjs   # 云端鉴权、首次合并、并发冲突、离线和清除恢复
```

## 部署（GitHub Pages + Cloudflare DNS）

1. 代码在 `coderirse/xigai-web`（`main` 分支根目录，含 `CNAME` = `test.caeamer.com`）。
2. 仓库 Settings → Pages：Source 选 `main` 根目录，Custom domain `test.caeamer.com`，Enforce HTTPS。
3. Cloudflare DNS：`CNAME test → coderirse.github.io`，**仅 DNS（灰云，proxied=false）**，与 `daily.caeamer.com` 相同做法。
4. 更新站点：改完代码/题库后 `git add`、`git commit`、`git push`，Pages 自动重新发布。

### 私人云备份服务

独立 Node.js 服务监听 `127.0.0.1:3010`，由现有 `api.caeamer.com` nginx 配置转发 `/api/xigai-sync/`，与 Reps 和贝壳课表服务分离。生产使用 `server/xigai-sync.service`，程序目录 `/opt/xigai-sync`，数据目录 `/var/lib/xigai-sync`（服务专属用户、0700）。`token.sha256` 只包含专属链接密钥的 SHA-256，`state.json` 包含单人快照、版本及显式替换代数，每次 PUT 校验基础版本后原子写入。保留服务器 data 目录才能延续既有云备份，重部署程序时不得清空。正式专属链接保存在操作者的未入库私有文件中；不得将密钥写到静态站点或日志。
