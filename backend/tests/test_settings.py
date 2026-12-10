from __future__ import annotations

import pytest
from pydantic import ValidationError

from app import preset
from app.errors import Invalid
from app.models.settings import (
    DEFAULT_DEBUT_DATE,
    BackendConfig,
    IntroUpdate,
    SiteSettings,
    SiteSettingsUpdate,
    UpstreamConfig,
)
from app.models.user import User
from app.services import settings as settings_service
from app.services.settings import parse_starbot_link
from app.storage import seeds
from app.storage.seeds import settings_store
from app.util import now_iso


@pytest.fixture
def actor() -> User:
    return User(
        id="u_settingstest",
        nickname="设置测试",
        role="system_admin",
        key="jz_settingstest",
        created_at=now_iso(),
    )


def test_debut_date_defaults_to_empty() -> None:
    assert SiteSettings().debut_date == ""
    assert SiteSettings().debut_date == DEFAULT_DEBUT_DATE

def test_legacy_settings_without_debut_date_still_load() -> None:
    raw = SiteSettings(title="旧配置", updated_at=now_iso()).model_dump(mode="json")
    raw.pop("debut_date")

    assert SiteSettings.model_validate(raw).debut_date == ""

def test_broken_debut_date_falls_back_instead_of_breaking_load() -> None:
    raw = SiteSettings(title="坏配置", updated_at=now_iso()).model_dump(mode="json")
    raw["debut_date"] = "去年"

    assert SiteSettings.model_validate(raw).debut_date == ""

def test_update_rejects_a_malformed_date() -> None:
    with pytest.raises(ValidationError):
        SiteSettingsUpdate(debut_date="2025/07/09")

def test_update_accepts_an_empty_date_as_reset() -> None:
    assert SiteSettingsUpdate(debut_date="").debut_date == DEFAULT_DEBUT_DATE

def test_update_persists_debut_date(actor: User) -> None:
    settings_service.update(actor, SiteSettingsUpdate(debut_date="2024-01-02"))

    assert settings_service.get().debut_date == "2024-01-02"
    assert settings_store.snapshot()["debut_date"] == "2024-01-02"

def test_update_leaves_debut_date_alone_when_not_sent(actor: User) -> None:
    settings_service.update(actor, SiteSettingsUpdate(debut_date="2024-01-02"))

    settings_service.update(actor, SiteSettingsUpdate(title="只改标题"))

    assert settings_service.get().debut_date == "2024-01-02"


def test_optional_features_have_open_source_defaults() -> None:
    doc = SiteSettings()

    assert doc.intro_enabled is True
    assert doc.eggs == []
    assert doc.calendar.public_enabled is False
    assert doc.upstream.host == ""
    assert doc.upstream.uid == ""


def test_public_settings_use_generic_title_and_exclude_unused_fields() -> None:
    doc = SiteSettings()

    assert doc.title == "主播的歌单"
    assert set(doc.profile.model_dump()) == {"name", "avatar", "hover_avatar", "room_id", "uid"}
    assert "announcement" not in settings_service.public_payload(doc, revision=1)


def test_github_widget_defaults_enabled_and_persists_toggle(actor: User) -> None:
    assert SiteSettings().github_enabled is True

    updated = settings_service.update(actor, SiteSettingsUpdate(github_enabled=False))

    assert updated.github_enabled is False
    assert settings_service.public_payload(updated, revision=1)["github_enabled"] is False


def test_intro_idcard_is_optional_and_can_be_saved_and_cleared(actor: User) -> None:
    assert SiteSettings.model_validate({"intro": {"title": "旧配置", "body": "介绍"}}).intro.idcard_image == ""

    updated = settings_service.update_intro(actor, IntroUpdate(idcard_image="idcard-test.webp"))

    assert updated.idcard_image == "idcard-test.webp"
    assert settings_service.public_payload(settings_service.get(), revision=1)["intro"]["idcard_image"] == "idcard-test.webp"

    cleared = settings_service.update_intro(actor, IntroUpdate(idcard_image=""))

    assert cleared.idcard_image == ""
    assert settings_service.get().intro.idcard_image == ""


def test_intro_visibility_is_independent_from_content(actor: User) -> None:
    original = settings_service.get().intro

    settings_service.update_intro(actor, IntroUpdate(enabled=False))

    assert settings_service.get().intro_enabled is False
    assert settings_service.get().intro == original


def test_upstream_config_can_be_saved_without_enable_switch(actor: User) -> None:
    updated = settings_service.update(
        actor,
        SiteSettingsUpdate(
            upstream=UpstreamConfig(host="example.com", uid="123")
        ),
    )
    assert updated.upstream.host == "example.com"
    assert updated.upstream.uid == "123"


def test_backend_config_is_persisted(actor: User) -> None:
    updated = settings_service.update(
        actor,
        SiteSettingsUpdate(
            backend=BackendConfig(
                session_ttl_days=10,
                remember_ttl_days=45,
                max_sessions_per_user=8,
                keep_backups=12,
            )
        ),
    )

    assert updated.backend.remember_ttl_days == 45
    assert settings_service.get().backend.keep_backups == 12


def test_starbot_link_parses_uid_from_query() -> None:
    parsed = parse_starbot_link("https://bot.starlwr.com/?uid=123456")

    assert parsed["host"] == "bot.starlwr.com"
    assert parsed["uid"] == "123456"
    assert parsed["link"] == "https://bot.starlwr.com/?uid=123456"


def test_starbot_link_parses_uid_from_path_without_scheme() -> None:
    parsed = parse_starbot_link("bot.starlwr.com/songlist/123456")

    assert parsed["host"] == "bot.starlwr.com"
    assert parsed["uid"] == "123456"


def test_starbot_link_rejects_missing_uid() -> None:
    with pytest.raises(Invalid):
        parse_starbot_link("https://bot.starlwr.com/")


def test_starbot_link_save_derives_connection(actor: User) -> None:
    updated = settings_service.update(
        actor,
        SiteSettingsUpdate(
            upstream=UpstreamConfig(
                link="https://bot.starlwr.com/songlist/123456"
            )
        ),
    )

    assert updated.upstream.host == "bot.starlwr.com"
    assert updated.upstream.uid == "123456"
    assert updated.upstream.uid == "123456"
    assert settings_service.get().songlist.command == "点歌 $"


def test_legacy_song_command_is_normalized_to_template() -> None:
    raw = SiteSettings().model_dump(mode="json")
    raw["songlist"]["command"] = "点歌"

    assert SiteSettings.model_validate(raw).songlist.command == "点歌 $"



def test_public_preset_clears_only_private_runtime_data() -> None:
    config = SiteSettings.model_validate(preset.settings_document())
    songs = preset.songs_document()["songs"]

    assert [song["name"] for song in songs] == ["连名带姓"]
    assert config.eggs == []
    assert config.calendar.public_enabled is False
    assert config.activity.enabled is False
    assert config.activity.link == ""
    assert config.activity.content is None
    assert config.upstream.host == ""
    assert config.upstream.uid == ""
    assert config.upstream.link == ""
    assert config.last_sync is None
    assert config.profile.avatar
    assert config.intro.idcard_image


def test_public_seed_has_empty_accounts_and_credentials() -> None:
    calendar_sync = seeds._seed_calendar_sync()
    other_import = seeds._seed_other_import()

    assert seeds._seed_users()["users"] == []
    assert seeds._seed_sessions()["sessions"] == []
    assert seeds._seed_calendar()["sessions"] == []
    assert calendar_sync["schedule_enabled"] is False
    assert calendar_sync["replay_enabled"] is False
    assert calendar_sync["cookies"] == ""
    assert calendar_sync["schedule_ai_api_key"] == ""
    assert calendar_sync["replay_ai_api_key"] == ""
    assert other_import["url"] == ""
    assert other_import["ai_api_key"] == ""
