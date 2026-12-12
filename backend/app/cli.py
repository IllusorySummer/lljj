from __future__ import annotations

import argparse
import json
import sys

from app.branding import replace_name
from app.bootstrap import _configure_stdout
from app.services import users as users_service
from app.storage import paths
from app.storage.seeds import ALL_STORES, load_all


def _find(user_id: str | None, use_builtin: bool):
    if use_builtin:
        user = users_service.find_builtin()
        if user is None:
            print("找不到内置系统管理员。", file=sys.stderr)
            raise SystemExit(1)
        return user
    if not user_id:
        print("请指定 --builtin 或 --user <id>", file=sys.stderr)
        raise SystemExit(2)
    user = users_service.find_by_id(user_id)
    if user is None:
        print(f"找不到账号 {user_id}", file=sys.stderr)
        raise SystemExit(1)
    return user

def cmd_key_show(args: argparse.Namespace) -> int:
    user = _find(args.user, args.builtin)
    print(f"昵称：{user.nickname}")
    print(f"角色：{user.role}")
    print(f"密钥：{user.key}")
    return 0

def cmd_key_rotate(args: argparse.Namespace) -> int:
    user = _find(args.user, args.builtin)
    if not args.yes:
        reply = input(f"确认重置「{user.nickname}」的密钥？该账号会立刻被登出 [y/N] ")
        if reply.strip().lower() not in ("y", "yes"):
            print("已取消。")
            return 1

    holder: dict = {}

    def mutate(doc: dict) -> None:
        for raw in doc["users"]:
            if raw.get("id") == user.id:
                from app.security import generate_key

                raw["key"] = generate_key()
                holder.update(raw)
        doc["revision"] = doc.get("revision", 0) + 1

    from app.storage.seeds import users_store

    users_store.update(mutate)

    from app.services import sessions

    sessions.revoke_for_user(user.id)

    print(f"新密钥：{holder['key']}")
    print("该账号的既有会话已全部吊销。")
    return 0

def cmd_doctor(args: argparse.Namespace) -> int:
    print(f"数据目录：{paths.data_dir()}")
    print()
    problems = 0

    for store in ALL_STORES:
        name = store.path.name
        try:
            store.load()
            doc = store.snapshot()
        except Exception as exc:
            print(f"  [损坏] {name}: {exc}")
            problems += 1
            continue

        revision = doc.get("revision", "-") if isinstance(doc, dict) else "-"
        count = ""
        if isinstance(doc, dict):
            for key in ("songs", "users", "sessions"):
                if key in doc:
                    count = f"，{key}={len(doc[key])}"
        print(f"  [正常] {name}  revision={revision}{count}")

    users = users_service.list_users()
    builtins = [u for u in users if u.is_builtin]
    if len(builtins) != 1:
        print(f"  [异常] 内置账号数量是 {len(builtins)}，应该是 1")
        problems += 1
    else:
        print(f"  [正常] 内置账号「{builtins[0].nickname}」")

    audit_path = paths.audit_file()
    if audit_path.is_file():
        lines = sum(1 for _ in audit_path.open(encoding="utf-8"))
        print(f"  [正常] audit.jsonl  共 {lines} 条")

    print()
    print("没有发现问题。" if problems == 0 else f"发现 {problems} 个问题。")
    return 1 if problems else 0

def cmd_stats(args: argparse.Namespace) -> int:
    from app.services import songs

    print(json.dumps(songs.stats(), ensure_ascii=False, indent=2))
    return 0


def cmd_s3_check(args: argparse.Namespace) -> int:
    from botocore.exceptions import BotoCoreError, ClientError

    from app.services.object_storage import ObjectStorageNotConfigured, object_storage

    try:
        result = object_storage.check_connection()
    except ObjectStorageNotConfigured as exc:
        print(str(exc), file=sys.stderr)
        return 2
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "Unknown")
        status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode", "-")
        print(f"对象存储连接失败：{code}（HTTP {status}）", file=sys.stderr)
        return 1
    except BotoCoreError as exc:
        print(f"对象存储连接失败：{type(exc).__name__}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def cmd_s3_migrate_activity(args: argparse.Namespace) -> int:
    from botocore.exceptions import BotoCoreError, ClientError

    from app.services import activity as activity_service
    from app.services.object_storage import ObjectStorageNotConfigured

    try:
        result = activity_service.migrate_activity_assets()
    except ObjectStorageNotConfigured as exc:
        print(str(exc), file=sys.stderr)
        return 2
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "Unknown")
        status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode", "-")
        print(f"活动图片迁移失败：{code}（HTTP {status}）", file=sys.stderr)
        return 1
    except BotoCoreError as exc:
        print(f"活动图片迁移失败：{type(exc).__name__}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="app.cli",
        description=replace_name("$name的歌单 —— 命令行工具"),
    )
    sub = parser.add_subparsers(dest="command", required=True)

    key = sub.add_parser("key", help="密钥管理")
    key_sub = key.add_subparsers(dest="action", required=True)

    show = key_sub.add_parser("show", help="显示密钥")
    show.add_argument("--builtin", action="store_true", help="内置系统管理员")
    show.add_argument("--user", help="账号 id")
    show.set_defaults(func=cmd_key_show)

    rotate = key_sub.add_parser("rotate", help="重置密钥")
    rotate.add_argument("--builtin", action="store_true")
    rotate.add_argument("--user")
    rotate.add_argument("-y", "--yes", action="store_true", help="跳过确认")
    rotate.set_defaults(func=cmd_key_rotate)

    doctor = sub.add_parser("doctor", help="校验所有数据文件")
    doctor.set_defaults(func=cmd_doctor)

    stats = sub.add_parser("stats", help="打印歌单统计")
    stats.set_defaults(func=cmd_stats)

    s3 = sub.add_parser("s3", help="对象存储")
    s3_sub = s3.add_subparsers(dest="action", required=True)
    s3_check = s3_sub.add_parser("check", help="检查对象存储配置与连接")
    s3_check.set_defaults(func=cmd_s3_check)
    s3_migrate = s3_sub.add_parser("migrate-activity", help="将本地活动图片迁移到对象存储")
    s3_migrate.set_defaults(func=cmd_s3_migrate_activity)

    return parser

def main() -> int:
    _configure_stdout()
    args = build_parser().parse_args()

    load_all()
    return args.func(args)

if __name__ == "__main__":
    raise SystemExit(main())
