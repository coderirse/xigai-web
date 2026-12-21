# 习概1722题 · 网页版

把 Reps App「刷题」模块完整复刻到浏览器里，面向 iOS 等不方便安装 Android 包的同学：
**背题模式（看答案 / 答题） / 模拟考试 / 错题重练 / 收藏练习 / 自定义组卷（题型配额、顺序/随机、倒计时） / 错题本 / 收藏 / 笔记 / 历史 / 学习备份导出导入**。
纯静态站点（HTML + CSS + 原生 ES Modules，无构建步骤、无第三方依赖），**直接访问，无登录/口令**；学习记录只存浏览器本地。

- 线上地址：<https://test.caeamer.com/>
- 仓库：<https://github.com/coderirse/xigai-web>（GitHub Pages）

## 目录

```
index.html              页面骨架
css/app.css             Material 3 靛蓝色板（浅/深跟随系统），移动端优先
js/app.js               路由、视图与交互（刷题/错题/收藏/历史/配置/结果/弹层/备份）
js/engine.js            判分 / 错题本规则 / 组卷 / 时间格式（对应 App 的 Grading、WrongBookRules、PaperBuilder、TimeFormat）
js/store.js             localStorage 学习记录、备份导入导出与校验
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
- 错题、收藏、笔记、刷题进度、历史、每模式上次配置保存在浏览器 `localStorage`（`xigai.state.v1`），不跨设备同步。
- 「更多 → 导出学习备份 / 导入学习备份」用 JSON 文件迁移或备份**学习记录**（不含题库内容）；「清除学习数据」清空全部记录。
- 错题本规则与 App 一致：答错收录；错题重练（或本次练习为错题重练）连续答对 2 次自动掌握；其他模式答对不影响错题本。
- 交卷才进历史；未交卷退出会询问「交卷存入历史 / 保存进度退出」，下次打开弹出「继续刷题？」可续做或重新开始。

## 测试

```bash
node tools/test-logic.mjs   # 判分/规则/组卷/备份/题库完整性
```

## 部署（GitHub Pages + Cloudflare DNS）

1. 代码在 `coderirse/xigai-web`（`main` 分支根目录，含 `CNAME` = `test.caeamer.com`）。
2. 仓库 Settings → Pages：Source 选 `main` 根目录，Custom domain `test.caeamer.com`，Enforce HTTPS。
3. Cloudflare DNS：`CNAME test → coderirse.github.io`，**仅 DNS（灰云，proxied=false）**，与 `daily.caeamer.com` 相同做法。
4. 更新站点：改完代码/题库后 `git add`、`git commit`、`git push`，Pages 自动重新发布。
