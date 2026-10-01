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
├── start_backend.bat        # 一键启动后端 (自动建 venv、装依赖、占端口处理)
└── start_admin-frontend.bat # 一键启动管理后台 (缺 node_modules 时自动 npm install)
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

- **微信开发者工具**：用自己的 AppID 打开 `miniprogram/`；把 `miniprogram/config/index.js` 的联调地址改成**自己电脑的局域网 IP**（跑 `start_backend.bat --lan-info` 会打印出来并核对配置）；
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

### 3. 微信小程序

用微信开发者工具导入 `miniprogram/` 目录：

- 模拟器联调走 `miniprogram/config/index.js` 里的 `localhost`；真机调试取消注释局域网 IP 那行
- 修改代码后需在开发者工具里重新编译（Ctrl+B）
- 后端需以 `--host 0.0.0.0` 启动，真机才能访问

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
- `tts_cache/`、`uploads/` 为运行期生成目录；`party_school.db` 为演示数据库 —— 这三样都**不入版本库**
