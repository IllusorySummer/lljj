from pydantic import BaseModel, Field, field_validator


class OtherImportConfig(BaseModel):
    url: str = ""
    ai_base_url: str = "https://api.kimi.com/coding/v1"
    ai_api_key: str = ""
    ai_model: str = "k3"
    prompt: str = ""

    @field_validator("url", "ai_base_url", "ai_model")
    @classmethod
    def trim(cls, value: str) -> str:
        return value.strip()


class OtherImportPreviewRequest(BaseModel):
    config: OtherImportConfig | None = None


class OtherImportSong(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    singer: str = Field(default="", max_length=200)
    language: str = Field(default="", max_length=24)
    style: str = Field(default="", max_length=60)
    pay: float | None = Field(default=None, ge=0)
    guard: int = Field(default=0, ge=0, le=3)
    remark: str | None = Field(default=None, max_length=200)
    video: str | None = Field(default=None, max_length=500)
    first: str = Field(default="", max_length=120)


class OtherImportSongBatch(BaseModel):
    songs: list[OtherImportSong] = Field(min_length=1, max_length=100)
