# LLJJ 歌单

## 介绍

[演示站点 - 铃鹿卷卷歌单](https://lljj.gg)

一个简洁、易用、功能强大的歌单系统，带后台，集成 AI。支持以下功能：

- 按歌名、歌手及其首字母或全拼字母搜索
- 按歌名、歌手、语言、风格、是否付费筛选
- 附带主播介绍页、直播日历页
- 附带后台管理系统，所有数据可视化管理，支持多账号/权限管理
- 集成 OpenAI 从 BiliBili 动态解析直播日历、从 BiliBili 合集解析直播回放等
- 支持背景彩蛋、活动按钮
- 富有细节的 UI 设计和简明的动画

LLJJ 不特指任何人，它是此句的缩写：

**L**ove **L**iberates; **J**udgment **J**ails.

爱使人自由，评判使人受囚。



## 安装与使用

### AI 部署（推荐）

推荐提示词：

```
帮我在服务器上部署此项目：https://github.com/IllusorySummer/lljj.git
```

### Docker 手动部署

安装：

```bash
 git clone https://github.com/IllusorySummer/lljj.git
 cd lljj
 docker compose up -d --build
```

查看系统管理员登录密钥：

```bash
docker compose exec app python -m app.cli key show --builtin
```

打开 `/login`登录后台进行自定义配置。


## 对象存储（可选）

站点动态图片默认保存在 `assets/dist`，包括头像、背景、名片、彩蛋和活动图片。前端构建产物、JSON 数据和本地备份不经过该目录。对象存储基础能力独立于现有本地资源，配置后不会自动迁移或删除本地文件。

配置 S3 后，**仅活动对话框图片**写入并读取对象存储，`/static/activity-*` 会跳转到预签名下载地址；头像、背景、名片、彩蛋和其他资源仍使用本地存储。未配置 S3 时，活动图片及其他资源全部保持原有本地模式。迁移到 S3 的活动图片可以保留本地副本作为回退。

在 `backend/.env` 或 Docker Compose 的环境变量中配置：

```bash
S3_ENDPOINT=https://your-s3-endpoint
S3_REGION=us-east-1
S3_BUCKET=your-bucket
S3_FORCE_PATH_STYLE=true
S3_ACCESS_KEY=your-access-key
S3_SECRET_KEY=your-secret-key
```

检查配置与连接：

```bash
cd backend
uv run python -m app.cli s3 check
```

将已有本地活动图片上传到 S3，并按文件大小校验。该命令可重复执行，已存在且大小一致的对象会跳过，不会删除本地副本：

```bash
uv run python -m app.cli s3 migrate-activity
```

后续功能可直接复用客户端：

```python
from app.services.object_storage import object_storage

object_storage.put_bytes("images/example.webp", data, content_type="image/webp")
content = object_storage.get_bytes("images/example.webp")
metadata = object_storage.head("images/example.webp")
url = object_storage.presigned_get("images/example.webp", expires_seconds=3600)
object_storage.delete("images/example.webp")
```

同时提供 `list(prefix=..., limit=...)` 列举对象和 `check_connection()` 只读连接检查。密钥不要提交到仓库。


## 构建

后端测试：

```bash
cd backend
uv run pytest
```

前端构建：

```bash
cd frontend
npm run build
```

端到端测试：

```bash
cd frontend
npm run test:e2e
node tests/_verify-activity.mjs
node tests/_verify-idcard.mjs
node tests/_verify-eggeditor.mjs
```



## 许可与贡献

本项目由 AI 100% 开发，欢迎提交 Issue 和 Pull Request。

你可以任意完整或部分地使用（包括商用）本项目，且无需任何引用。