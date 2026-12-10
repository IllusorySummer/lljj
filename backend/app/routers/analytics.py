from __future__ import annotations

from fastapi import APIRouter, Request, Response
from pydantic import ValidationError

from app.deps import AnalyticsReader
from app.errors import Invalid
from app.models.analytics import AnalyticsStats, EventIn, Range
from app.services import analytics

router = APIRouter(prefix="/api", tags=["analytics"])


@router.post("/analytics/event", status_code=204)
async def record_event(request: Request) -> Response:
    body = await request.body()
    if len(body) > 4096:
        raise Invalid("请求体过大")
    try:
        payload = EventIn.model_validate_json(body)
    except ValidationError as exc:
        raise Invalid() from exc
    client = request.client.host if request.client else "unknown"
    analytics.record(
        payload,
        ip=client,
        user_agent=request.headers.get("user-agent", ""),
    )
    return Response(status_code=204)

@router.get("/admin/analytics", response_model=AnalyticsStats)
def read_stats(response: Response, _: AnalyticsReader, range: Range = "all") -> AnalyticsStats:
    response.headers["Cache-Control"] = "no-store"
    return analytics.stats(range)
