from __future__ import annotations

import logging
import os
import sys
import unicodedata

from app.branding import replace_name
from app.models.user import User
from app.services import users as users_service
from app.storage import paths
from app.storage.seeds import load_all

logger = logging.getLogger(__name__)


def _configure_stdout() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError, OSError):
            pass

def bootstrap() -> User:
    _configure_stdout()
    paths.data_dir().mkdir(parents=True, exist_ok=True)

    load_all()

    builtin, created = users_service.bootstrap_builtin()
    _write_first_boot_key(builtin, created)
    _announce(builtin, created)
    return builtin

def _write_first_boot_key(builtin: User, created: bool) -> None:
    path = paths.first_boot_key_file()
    if path.exists() and not created:
        return
    if not created:
        return

    path.write_text(
        replace_name(
            "$name的歌单 —— 系统管理员密钥\n"
            "==============================\n\n"
            f"昵称：{builtin.nickname}\n"
            f"密钥：{builtin.key}\n\n"
            "请立刻把密钥保存到密码管理器，然后删除本文件。\n"
            "忘记密钥时可以在服务器上执行：\n"
            "    python -m app.cli key show --builtin\n"
            "密钥不会因为重启而改变。\n"
        ),
        encoding="utf-8",
        newline="\n",
    )
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass

def _announce(builtin: User, created: bool) -> None:
    if created:
        logger.warning("已创建内置系统管理员「%s」，密钥已写入 %s",
                       builtin.nickname, paths.first_boot_key_file().name)

    inner = 62
    lines = [
        replace_name("$name的歌单 · 系统管理员已就绪"),
        None,
        f"昵称：{builtin.nickname}",
        f"密钥：{builtin.key}",
        None,
        "用这个密钥登录 /admin。没有用户名，也没有密码。",
        "密钥不会因为重启而改变，也随时可以在服务器上查看：",
        "    python -m app.cli key show --builtin",
    ]

    print("╔" + "═" * inner + "╗", flush=True)
    for line in lines:
        if line is None:
            print("╠" + "═" * inner + "╣", flush=True)
            continue
        print("║  " + _pad(line, inner - 2) + "║", flush=True)
    print("╚" + "═" * inner + "╝", flush=True)
    print(flush=True)

def _display_width(text: str) -> int:
    return sum(
        2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1 for ch in text
    )

def _pad(text: str, width: int) -> str:
    return text + " " * max(0, width - _display_width(text))
