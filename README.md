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