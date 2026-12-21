# 智慧党建系统（数智党校学习系统）

AI 驱动的智慧党建学习平台，包含 Web 管理后台、微信小程序与 AI 智能服务。
（竞赛作品【A08】基于AI的数智党校学习系统）

## 项目结构

```
├── admin-frontend/   # Web 管理后台 (React 19 + TypeScript + Ant Design 5 + ECharts)
├── backend/          # 后端 API 服务 (Python FastAPI + SQLAlchemy 2 async + SQLite)
│   └── party_school.db   # 演示数据库(未入库:首次启动自动建库并写入种子数据)
├── ai_models/        # AI 模型服务 (DeepSeek NL2SQL + 智能评估 + 个性化推荐)
├── miniprogram/      # 微信小程序 (原生框架, 含适老化「关怀模式」)
├── start_backend.bat        # 一键启动后端 (自动建 venv、装依赖、占端口处理;--lan-info 打印真机调试地址)
├── start_admin-frontend.bat # 一键启动管理后台 (缺 node_modules 时自动 npm install)
├── 启动公网隧道.bat          # 把本机 8001 暴露成 https://xxx.trycloudflare.com (手机真机 / 外网演示)
└── 更新公网地址.bat          # 隧道地址变了以后,重新指向前端线上地址
```

> 本机另有 `docs/`（设计文档、UI 原型与实施记录）与题库原始资料，**不纳入版本库**（原因见下一节）。

## 克隆后要自己配的东西（仓库里没有）

`.gitignore` 排除了密钥、依赖与运行数据，所以 clone 下来还不能直接跑，需要补四样：

| 缺什么 | 怎么补 |
|---|---|
| `backend/.env`、`ai_models/.env`、`admin-frontend/.env` | 各自复制模板：`copy backend\.env.example backend\.env`（macOS/Linux 用 `cp`），再填入自己的密钥（DeepSeek、腾讯云 ASR、微信公众号等） |
| `.venv/`（Python 依赖） | 双击 `start_backend.bat`，自动创建并安装 |
| `admin-frontend/node_modules/` | `cd admin-frontend` 然后 `npm install`（`.npmrc` 已固定国内镜像源） |
| `backend/party_school.db` | 后端首次启动自动建库并写入种子数据 |

另外两件只有本机才有的东西：

- **微信开发者工具**：用自己的 AppID 打开 `miniprogram/`；`miniprogram/config/index.js` 默认是 `http://localhost:8001/api/v1`（模拟器直接可用），**真机调试**再换成自己电脑的局域网 IP（`start_backend.bat --lan-info` 会打印当前 IP 和手机自测地址）；
- **`docs/`**（设计文档与 UI 原型）与题库原始资料：只在作者本机保留，需要请向作者索取。

**提交前自检**：双击 `提交前检查.bat` —— 它会列出本次暂存的内容，并扫描危险路径（`.env`、`*.db`、`node_modules` …）与密钥特征；两段都为空再提交。

## 快速启动

### 1. 后端

双击 `start_backend.bat`（或命令行）：

```bash
backend/.venv/Scripts/python -m uvicorn app.main:app --host 0.0.0.0 --port 8001 --reload
```

- 服务地址 http://localhost:8001 ，API 文档 http://localhost:8001/docs
- 首次启动自动创建 `.venv` 并安装依赖；pypi 官方源连不上时脚本会自动改用清华镜像
- `.venv` 不入版本库（体积大且与机器相关），首次启动脚本会自建

### 2. 管理后台

双击 `start_admin-frontend.bat`，访问 http://localhost:5173

- 默认账号：`admin` / `admin123`
- npm 源已通过 `admin-frontend/.npmrc` 固定为 npmmirror 镜像

#### 数据统计与学员明细

在管理后台进入「数据统计 → 学员明细」，可按姓名或账号搜索。点击姓名或「查看详情」，可按学习记录、正式考试、自主练习查看个人进度和每次作答。打开离线预览后，点击顶部「数据统计」，搜索示例账号 `demo1` 即可体验。Excel 导出需连接后端。

- 管理员和超级管理员可查看全校、按组织筛选和调整评价权重。点击组织对比中的名称会打开该组织的学员名单。
- 支部书记只能查看和导出本支部直属学员的统计，不包含下级组织。统计接口根据当前登录账号限定范围。
- 在用学员包括党员与支部书记。学习记录完成率按记录统计，个人应学完成率按已下发必修任务中的已发布内容去重计算，选修和自学单独显示。
- 正式考试以每人每场最高百分制成绩计算均分。通过率只统计已有判定的成绩，同场任一次通过即算通过。练习不计入正式考试指标。

#### AI 助手与关怀版

双击项目根目录的 `智慧党建管理后台预览.html`，或用 `start-assistant-preview.cmd` 启动本地预览。可以切换支部书记和超级管理员。这里使用内存示例数据，刷新后重置，不会向正式后台发布任务或考试。实际数据查询和文件导出请使用连接后端的管理后台。

单文件预览包含页面、样式、图片和离线语音模型，不随 Git 同步。更新代码后，在 `admin-frontend` 中安装好前端依赖并准备语音资源，再运行 `python build_assistant_preview.py` 即可重新生成。

- 首次登录后选择「普通版」或「关怀版」。进入关怀版后，在页面顶部的「字号」中选择 1 至 6 档。当前设备会按账号记住版本和字号，切回普通版后再进入关怀版也会恢复上次的字号。
- 关怀版的「语音助手」会定位到输入按钮，点击「本地语音输入」才开始请求麦克风权限。
- 点击首页示例或管理建议只会填入输入框。发送后，助手在本地识别管理指令。「本月本支部学习完成率」直接查询数据，「为本支部安排考试」会打开考试方案供核对。书记可用「本支部」限定直属组织，未限定时学习查询可包含授权的下级组织。
- 试试「根据本支部错题组卷，再安排下周考试」。先核对组织、题目、分值并保存草稿，发布试卷后再安排考试。保存草稿不会向学员发布。

**准备中文语音资源**

中文语音模型和运行库与 RAG 模型一样随仓库提供。为适应 GitHub 代签的请求大小限制，模型保存在 `admin-frontend/asr-model/` 的两个分片中。npm 开发、预览和构建命令会在本地校验并合并，正常克隆后无需下载。浏览器首次使用时仍需从本站加载约 48 MB 的文件。模型为 Vosk small-cn 0.22，运行库为 vosk-browser 0.0.8，许可见 `admin-frontend/static/asr/`。

在 `admin-frontend` 中运行 `npm run build`，构建会校验 `dist/asr/` 的模型、运行库和音频处理脚本。发布整个 `dist`，再运行 `npm run verify:asr -- https://站点域名/` 核对实际响应。使用 `更新公网地址.bat` 前请先通过 Netlify CLI 登录并关联演示站点，脚本会重新构建、发布并检查演示站。

文件缺失或损坏时优先从 Git 恢复。也可以在空的资源目录中用 `python prepare_asr.py` 重新生成模型和运行库，或通过 `--model-zip` 指定官方压缩包。升级模型时同步更新校验值并验证浏览器能完成加载。

请在 HTTPS 或本机 localhost、127.0.0.1 上使用麦克风。录音在浏览器内识别，停止后可修改文字再发送。即使语音文件不可用，仍可使用键盘输入。

在 `admin-frontend` 中使用 Node 24 运行 `npm run test:assistant`，可检查管理指令分流、组织选择、时间解析和草稿复核。

### 3. 微信小程序

用微信开发者工具导入 `miniprogram/` 目录：

- **模拟器**（默认）：`miniprogram/config/index.js` 是 `http://localhost:8001/api/v1`，改完存盘后在工具里重新编译（Ctrl+B）
- **真机调试**：把那一行改成 `http://<电脑局域网IP>:8001/api/v1`。手机和电脑要在同一网段，用手机浏览器打开 `http://<IP>:8001/docs` 能看到接口文档页才算通；打不开多半是防火墙/路由器隔离
- **跨网段或对外演示**：跑 `启动公网隧道.bat`，拿到 `https://xxx.trycloudflare.com` 后填成 `https://xxx.trycloudflare.com/api/v1`（地址每次启动都变，前端线上地址用 `更新公网地址.bat` 重新指）
- 后端需以 `--host 0.0.0.0` 启动，真机才能访问

## RAG 知识检索（embedding 模型）

RAG 的向量模型是 **bge-small-zh-v1.5 的 int8 量化版**（ONNX），**已随仓库提供**，clone 下来不用再下载就能离线跑检索：

```
backend/embedding_models/bge-small-zh-v1.5/
├── model.onnx      22.9 MB   # int8 量化版（fp32 约 91 MB，会超过 GitHub 的单文件警戒线）
└── tokenizer.json   0.4 MB
```

- 为什么要入库：为了「clone 即跑」。代价是一次性的 23 MB 二进制历史（权重固定，不会自己变，所以不会有第二份）
- 模型缺失或损坏时：`ai_models/embedding.py` 会打日志「知识检索降级为截断模式」，**后端照常启动**，只是检索质量下降、不报错
- 想重新下载 / 换机器：`python backend/scripts/download_embedding_model.py`（走 hf-mirror，幂等；`--full` 下 fp32 版）
- 真到要换模型那天：整目录替换会让旧版本永久留在 git 历史里；想彻底清掉得 `git filter-repo` 重写历史。因此**能不动就不动**

## 主要功能

- **学习管理**：学习任务、公开内容、视频学习、学习进度与记录
- **考试系统**：考试/练习双模式，倒计时自动交卷、练习模式答题锁定、AI 题目解析
- **AI 服务**：NL2SQL 数据问答、综合素质评估、个性化内容推荐、AI 助手（流式输出）
- **免手语音答题**（答题页 / 我的复习）：语音读题 → 固定 5 秒录音窗 → 说 A/B/C/D 作答 → 3 秒纠错窗；支持语音指令（下一题 / 上一题 / 再说一遍 / 查看对错 / 重答 / 查看原文 / 退出）；多选题必须说「确认」才提交，**交卷等不可逆动作仍需手点确认**
- **艾宾浩斯复习**：按间隔复习曲线自动生成每日复习任务
- **适老化「关怀模式」**（小程序内一键切换，标准 ↔ 关怀）：
  - 视觉：超大字体五档可调、高对比红金配色、去除装饰与动效
  - 操作：底部仅保留 学习/考试/消息 三个大字 tab；「一键呼叫管理员」电话求助
  - 内容：全文语音朗读、答题自动读题、关键结论红色加粗高亮、语速五档可调
  - 语音由后端 edge-tts 合成（`backend/tts_cache/` 自动缓存，可随时删除）
  - 呼叫号码在 `backend/.env` 的 `CONTACT_PHONE` 配置，留空时前端提示暂未配置

## 环境注意事项

- 需要 Python 3.10+、Node.js 20+；Python 3.14 与本项目锁定的依赖版本不兼容，建议 3.12/3.13
- 本机 `localhost` 解析会先试 IPv6 再回退，每个请求约慢 2 秒；介意可把联调地址改成 `127.0.0.1`
- 语音合成与 AI 服务需联网；断网时朗读功能会提示不可用，不影响其余功能
- **AI 接口 500 / 前端提示「AI 生成中断」→ 先查系统代理**：Windows 上如果装了 Steam++（瓦特工具箱）一类加速器，它会把「系统代理」写进注册表（如 `127.0.0.1:26561`）。Python 的 httpx 会读到这个代理（环境变量里看不到），调 DeepSeek 时 TLS 握手失败，SDK 抛 `Connection error.`，接口就返回 500。
  判据：`backend/party_school.db` 的 `ai_chat_logs` 最后一行 `is_success=0`、`error_message='Connection error.'`；同一台机器用裸 socket 直连 `api.deepseek.com:443` 却能验证通过。
  处理三选一：① 关掉系统代理；② 启动后端前在该窗口执行 `set NO_PROXY=*`（只影响这个进程，不动全局代理）；③ 给 SDK 传 `http_client=httpx.AsyncClient(trust_env=False)`
- `tts_cache/`、`uploads/` 为运行期生成目录；`party_school.db` 为演示数据库；`.venv/`、`node_modules/`、`.agents/` 是本地依赖与工具目录 —— 这些**都不入版本库**。RAG 的 embedding 模型**例外**，已入库（见上一节）
