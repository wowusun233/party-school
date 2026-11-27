# 协作开发说明（两个人 / 多个人一起改这个项目）

> 这份文档只讲**怎么一起干活**。第一次拿到代码要配什么（`.env`、依赖、联调 IP），看 [README.md](README.md) 的「克隆后要自己配的东西」和「快速启动」两节。

---

## 0. 三条铁规矩（先记住这个）

1. **不要 `git push --force` 到 `main`** —— 会把对方的提交直接冲掉。
2. **`.env`、密钥、数据库、`docs/`、`node_modules/` 永远不要提交**（`.gitignore` 已经挡住，别用 `git add -f` 绕过）。
3. **推送前先 `git pull --rebase`** —— 冲突在自己电脑上暴露，比推上去才发现好收拾得多。

---

## 1. 第一次：拿到代码

```bash
git clone https://github.com/wowusun233/party-school.git
cd party-school
git config user.name  "你的名字"          # 让提交记录能看出是谁改的
git config user.email "你的邮箱"
```

然后按 README 补齐本机缺的东西：

```bash
copy backend\.env.example backend\.env        # Windows；macOS/Linux 用 cp
# 填自己的密钥（DeepSeek / 腾讯云 ASR / 微信公众号 …）
双击 start_backend.bat                        # 自动建 .venv 并装依赖
```

---

## 2. 日常流程：一人一分支，走 Pull Request

**不要两个人同时直接改 `main`。**标准动作：

```bash
# ① 开工前：同步最新的 main
git switch main
git pull

# ② 开一个自己的分支（名字用"要做什么"，别用"test1"）
git switch -c feat/语音答题

# ③ 干活……（改代码、跑测试，见第 4 节）

# ④ 提交并推自己的分支
git add -A
git commit -m "feat(小程序): 语音答题支持按住说话"
git push -u origin feat/语音答题
```

⑤ 去 GitHub 仓库页面 → 会出现 **Compare & pull request** → 点它 → **Create pull request** →
对方（或你）看一眼改动 → **Merge pull request**。

⑥ 合并后回到本地：

```bash
git switch main
git pull
git branch -d feat/语音答题        # 删掉已经合并的分支
```

> 如果一个人还没准备好 PR，另一个人可以先在 `main` 上继续 —— 但**每次 push 前都要 `git pull --rebase`**。

---

## 3. 分工建议（按目录分，冲突能少 90%）

| 谁 | 负责目录 |
|---|---|
| A | `miniprogram/`（微信小程序：页面、组件、行为层、测试） |
| B | `backend/`（FastAPI 接口、模型、pytest）+ `admin-frontend/` |

需要改**对方负责的目录**时：先开分支、改完开 PR，让对方看一眼再合 —— 不要各改一半再合。

---

## 4. 提交前必须做的两件事

1. **跑测试**（项目里的测试都是零依赖的，很快）：

```bash
# 小程序（10 套，每套自带 PASS/FAIL 输出）
node miniprogram/tests/speak-text.test.js
node miniprogram/tests/definitions.test.js
node miniprogram/tests/asr.test.js
node miniprogram/tests/asr-contract.test.js
node miniprogram/tests/voice-input.test.js
node miniprogram/tests/voice-answer.test.js
node miniprogram/tests/voice-quiz.test.js
node miniprogram/tests/voice-review.test.js
node miniprogram/tests/option-label.test.js
node miniprogram/tests/ai-float.test.js

# 后端
cd backend && ..\.venv\Scripts\python.exe -m pytest tests -q
```

2. **双击 `提交前检查.bat`** —— 它列出本次暂存的内容并扫描危险路径（`.env`、`*.db`、`node_modules`…）与密钥特征。**两段都为空再 push**。

3. **确认能连上 GitHub**：本仓库的 git 配置走本地加速代理（`http.proxy = http://127.0.0.1:26561`），**加速器（Steam++/瓦特工具箱）必须开着**，否则 push 会报：

```text
fatal: unable to access '...': Failed to connect to github.com port 443 via 127.0.0.1
```

自检：`git ls-remote origin` 能列出 refs 就没问题。**不要用 `--noproxy` 硬直连** —— 国内网络对 GitHub 的 TLS 会被中间设备换掉证书，报 `unable to get local issuer certificate`，照样推不上去。

---

## 5. 不要提交的东西（`git status` 里看到它们请忽略）

| 不该提交 | 为什么 |
|---|---|
| `backend/.env`、`ai_models/.env`、`admin-frontend/.env` | 里面有数据库密码、腾讯云/DeepSeek 密钥 |
| `backend/party_school.db*`（含 `-wal` / `-shm`） | 本机运行数据（含真实用户数据） |
| `backend/uploads/`、`backend/tts_cache/`、`backend/asr_debug/` | 用户上传、语音缓存、调试音频 |
| `docs/` | 设计文档与原型只在作者本机保留 |
| `node_modules/`、`.venv/`、`dist/` | 依赖与构建产物，体积大且与机器相关 |
| `.agents/` | 本机 AI 工具目录（体积大、与个人工具链绑定） |
| 任何 **token / 密钥 / 密码**（哪怕是截图或聊天里） | 泄露了立刻去对应平台 **Revoke** 重新生成 |

> **例外**：`backend/embedding_models/`（bge-small-zh-v1.5 的 int8 ONNX 模型，约 23MB）**是入库的** —— 为了让 clone 下来直接能跑 RAG 检索。别把它当"大文件"顺手清掉；真要换模型，先想清楚历史里那份旧权重清不掉（见 README 的「RAG 知识检索」）。

---

## 6. 冲突怎么解

```bash
git pull --rebase                 # 或 git switch main && git merge 你的分支
# 冲突文件里会出现:
#   <<<<<<< HEAD
#   你的版本
#   =======
#   对方的版本
#   >>>>>>> origin/main
```

1. 打开冲突文件，把三行标记连内容一起改成**语义正确**的最终版本（不要只是二选一）；
2. `git add <冲突文件>`；
3. `git rebase --continue`（merge 场景就 `git commit`）；
4. 再跑一遍第 4 节的测试，绿了再 push。

**看不明白怎么合** → 停手，把冲突文件的路径发出来一起看，别硬删对方的代码。

---

## 7. 这个项目的代码约定（踩过坑总结的，请照做）

### 小程序

- **纯逻辑一律放 `miniprogram/utils/`**（零依赖、能直接用 node 测）；页面/行为层只做"接线"。
- **`behaviors/*.js` 顶层只导出 `Behavior({...})`**，顶层字段必须是框架认的那几个 —— `tests/definitions.test.js` 会扫白名单，加自定义顶层字段会直接红。
- **常量不要挂在 Behavior 导出对象上**，放 `utils/*-core.js` 里导出（有测试盯着）。
- **WXML 里 flex 容器中不要放裸文本节点**，要包一层 `<text>`（真机上会量不到尺寸、字不显示）。
- **WXML 注释里不要写尖括号标签名**（`definitions.test.js` 不过滤注释，会误判标签配对）。
- **改了 `.wxss` / `.wxml` 后**：开发者工具里重新编译；样式没生效就「清缓存 → 全部清除」再编译（热更新偶尔失效）。
- **真机才能验的**：录音、麦克风权限、音频通道（TTS 与录音抢通道）、布局像素 —— 模拟器上正常不代表真机正常。
- **`miniprogram/config/index.js` 的联调地址别带着个人 IP 提交**：默认 `localhost`；真机调试临时改成本机局域网 IP 或公网隧道地址，**提交前改回 `localhost`**，否则别人拉下来直接连不上。

### 测试（这是本项目最重要的习惯）

- **假实现必须由真模块派生**：`Object.assign({}, require('../utils/asr'), { ... })`，不要手写一个"比真实现还宽"的替身。
- **假实现必须按真契约回调**。真实事故：`asr.transcribe` 的契约是 `onDone(text)`（字符串），调用方写成了 `onDone(res) { res.text }`；而测试里的假 asr 恰好按错误契约传了 `{text:'B'}` 对象 —— **于是"读错字段"这个 bug 被测试完美掩盖，真机上表现为"识别永远为空"**。
  为此专门加了 `tests/asr-contract.test.js`：**跑真的 `asr.transcribe`，只桩 `wx.uploadFile`**。
- **关键接缝（模块之间的调用约定）要有一条跑真实实现的测试**，不能全靠替身。

### 提交信息

```
feat(范围): 做了什么
fix(范围): 修了什么
docs(范围): 文档
chore(范围): 杂项（依赖、脚本、gitignore）
```

范围用 `小程序` / `后端` / `管理后台` / `语音答题` 之类的中文即可，**中文提交信息完全可以**。

### 产品红线（改这些功能时注意）

- **不可逆操作不允许语音自动执行**：考试「交卷」、练习「提交」必须用户手点 + 二次确认。
- **隐私**：录音音频识别成功后**立刻删除**，不在手机和服务器上留存。
- **考试规则不能因为用了语音就变简单**：计时、判分、防作弊逻辑与手动作答完全一致。

---

## 8. 出问题找谁

- 仓库 / 环境 / 合并相关：仓库 Owner（GitHub: `wowusun233`）
- 谁负责哪块：见第 3 节的分工表
