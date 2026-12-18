"""CRUD endpoints for user projects (/api/projects).

Every project belongs to the signed-in user's account (`account_id`) and stores
the C01–C04 wizard outputs in JSONB so users can maintain multiple independent
projects across sessions and devices.
"""

import uuid
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.guards import check_origin
from app.auth.sessions import require_user
from app.db import get_db, utcnow
from app.models import Project, User

router = APIRouter(prefix="/api/projects", tags=["Projects"], dependencies=[Depends(check_origin)])

DEFAULT_PROJECT_NAME = "Untitled Project"
MAX_NAME_LENGTH = 120
_STEP_KEYS = frozenset({"step1", "step2", "step3", "step4"})


def _clean_name(raw: str) -> str:
    name = raw.strip()
    if not name:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Project name cannot be blank."
        )
    if len(name) > MAX_NAME_LENGTH:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Project name must be {MAX_NAME_LENGTH} characters or fewer.",
        )
    return name


def _sanitize_state(raw: dict[str, Any]) -> dict[str, Any]:
    return {
        key: val
        for key, val in raw.items()
        if key in _STEP_KEYS and isinstance(val, dict)
    }


def _as_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num


def _as_int(value: Any) -> int | None:
    num = _as_float(value)
    return int(round(num)) if num is not None else None


def _furthest_step(has_step1: bool, has_step2: bool, has_step3: bool, has_step4: bool) -> int:
    if has_step4:
        return 5
    if has_step3:
        return 4
    if has_step2:
        return 3
    if has_step1:
        return 2
    return 1


class ProjectCreateIn(BaseModel):
    name: str | None = Field(default=None, max_length=256)
    state: dict[str, Any] | None = None


class ProjectUpdateIn(BaseModel):
    name: str | None = Field(default=None, max_length=256)
    state: dict[str, Any] | None = None


class ProjectSummaryOut(BaseModel):
    id: uuid.UUID
    name: str
    created_at: datetime
    updated_at: datetime
    furthest_step: int
    district: str | None = None
    province: str | None = None
    finish_grade: str | None = None
    floors: int | None = None
    floor_area_sqm: float | None = None
    total_lkr: float | None = None
    duration_weeks: float | None = None

    @classmethod
    def from_project(cls, project: Project) -> "ProjectSummaryOut":
        state = project.state or {}
        step1 = state.get("step1") if isinstance(state.get("step1"), dict) else {}
        step2 = state.get("step2") if isinstance(state.get("step2"), dict) else {}
        step3 = state.get("step3") if isinstance(state.get("step3"), dict) else {}
        step4 = state.get("step4") if isinstance(state.get("step4"), dict) else {}

        schema = (
            step1.get("buildingSchema")
            if isinstance(step1.get("buildingSchema"), dict)
            else None
        )
        estimate = step2.get("estimate") if isinstance(step2.get("estimate"), dict) else None
        timeline = step3.get("timeline") if isinstance(step3.get("timeline"), dict) else None
        has_step3 = isinstance(step3.get("schedulePayload"), dict)
        has_step4 = step4.get("c04ProjectId") is not None

        floors = _as_int(schema.get("floors")) if schema else None
        footprint = _as_float(schema.get("footprint_sqm")) if schema else None
        cost_area = (
            _as_float(estimate.get("feeds_downstream", {}).get("floor_area_sqm"))
            if estimate and isinstance(estimate.get("feeds_downstream"), dict)
            else None
        )
        floor_area = (
            cost_area
            if cost_area is not None
            else (
                round(footprint * floors, 2)
                if footprint is not None and floors is not None
                else None
            )
        )
        total_lkr = (
            _as_float(estimate.get("summary", {}).get("total_lkr"))
            if estimate and isinstance(estimate.get("summary"), dict)
            else None
        )
        duration_weeks = (
            _as_float(timeline.get("total_project_duration_weeks")) if timeline else None
        )

        return cls(
            id=project.id,
            name=project.name,
            created_at=project.created_at,
            updated_at=project.updated_at,
            furthest_step=_furthest_step(
                schema is not None, estimate is not None, has_step3, has_step4
            ),
            district=(schema.get("district") or None) if schema else None,
            province=(schema.get("province") or None) if schema else None,
            finish_grade=(schema.get("finish_grade") or None) if schema else None,
            floors=floors,
            floor_area_sqm=floor_area,
            total_lkr=total_lkr,
            duration_weeks=duration_weeks,
        )


class ProjectOut(ProjectSummaryOut):
    state: dict[str, Any]

    @classmethod
    def from_project(cls, project: Project) -> "ProjectOut":
        summary = ProjectSummaryOut.from_project(project)
        return cls(**summary.model_dump(), state=project.state or {})


async def _load_owned_project(
    db: AsyncSession, project_id: uuid.UUID, account_id: uuid.UUID
) -> Project:
    project = (
        await db.execute(
            select(Project).where(
                Project.id == project_id, Project.account_id == account_id
            )
        )
    ).scalar_one_or_none()
    if project is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Project not found.")
    return project


@router.get("", response_model=list[ProjectSummaryOut])
async def list_projects(
    user: User = Depends(require_user), db: AsyncSession = Depends(get_db)
):
    """List projects for the signed-in account without transferring large step payloads."""
    stmt = (
        select(
            Project.id,
            Project.name,
            Project.created_at,
            Project.updated_at,
            Project.state[("step1", "buildingSchema")].is_not(None).label("has_step1"),
            Project.state[("step2", "estimate")].is_not(None).label("has_step2"),
            Project.state[("step3", "schedulePayload")].is_not(None).label("has_step3"),
            Project.state[("step4", "c04ProjectId")].astext.is_not(None).label("has_step4"),
            Project.state[("step1", "buildingSchema", "district")].astext.label("district"),
            Project.state[("step1", "buildingSchema", "province")].astext.label("province"),
            Project.state[("step1", "buildingSchema", "finish_grade")].astext.label("finish_grade"),
            Project.state[("step1", "buildingSchema", "floors")].astext.label("floors"),
            Project.state[("step1", "buildingSchema", "footprint_sqm")].astext.label("footprint_sqm"),
            Project.state[("step2", "estimate", "feeds_downstream", "floor_area_sqm")].astext.label(
                "cost_area"
            ),
            Project.state[("step2", "estimate", "summary", "total_lkr")].astext.label("total_lkr"),
            Project.state[("step3", "timeline", "total_project_duration_weeks")].astext.label(
                "duration_weeks"
            ),
        )
        .where(Project.account_id == user.account_id)
        .order_by(Project.updated_at.desc(), Project.created_at.desc())
    )
    rows = (await db.execute(stmt)).all()
    results: list[ProjectSummaryOut] = []
    for row in rows:
        floors = _as_int(row.floors)
        footprint = _as_float(row.footprint_sqm)
        cost_area = _as_float(row.cost_area)
        floor_area = (
            cost_area
            if cost_area is not None
            else (
                round(footprint * floors, 2)
                if footprint is not None and floors is not None
                else None
            )
        )
        results.append(
            ProjectSummaryOut(
                id=row.id,
                name=row.name,
                created_at=row.created_at,
                updated_at=row.updated_at,
                furthest_step=_furthest_step(
                    bool(row.has_step1),
                    bool(row.has_step2),
                    bool(row.has_step3),
                    bool(row.has_step4),
                ),
                district=row.district or None,
                province=row.province or None,
                finish_grade=row.finish_grade or None,
                floors=floors,
                floor_area_sqm=floor_area,
                total_lkr=_as_float(row.total_lkr),
                duration_weeks=_as_float(row.duration_weeks),
            )
        )
    return results


@router.post("", response_model=ProjectOut, status_code=status.HTTP_201_CREATED)
async def create_project(
    body: ProjectCreateIn | None = None,
    user: User = Depends(require_user),
    db: AsyncSession = Depends(get_db),
):
    name = (
        _clean_name(body.name)
        if body is not None and body.name is not None
        else DEFAULT_PROJECT_NAME
    )
    state = _sanitize_state(body.state) if body is not None and body.state else {}
    now = utcnow()
    project = Project(
        account_id=user.account_id,
        created_by_user_id=user.id,
        name=name,
        state=state,
        created_at=now,
        updated_at=now,
    )
    db.add(project)
    await db.commit()
    await db.refresh(project)
    return ProjectOut.from_project(project)


@router.get("/{project_id}", response_model=ProjectOut)
async def get_project(
    project_id: uuid.UUID,
    user: User = Depends(require_user),
    db: AsyncSession = Depends(get_db),
):
    project = await _load_owned_project(db, project_id, user.account_id)
    return ProjectOut.from_project(project)


@router.patch("/{project_id}", response_model=ProjectSummaryOut)
async def update_project(
    project_id: uuid.UUID,
    body: ProjectUpdateIn,
    user: User = Depends(require_user),
    db: AsyncSession = Depends(get_db),
):
    project = await _load_owned_project(db, project_id, user.account_id)
    changed = False

    if "name" in body.model_fields_set:
        if body.name is None:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, "Project name cannot be blank."
            )
        project.name = _clean_name(body.name)
        changed = True

    if "state" in body.model_fields_set:
        if body.state is None:
            project.state = {}
        else:
            project.state = _sanitize_state(body.state)
        changed = True

    if changed:
        project.updated_at = utcnow()
        await db.commit()
        await db.refresh(project)

    return ProjectSummaryOut.from_project(project)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_project(
    project_id: uuid.UUID,
    user: User = Depends(require_user),
    db: AsyncSession = Depends(get_db),
):
    project = await _load_owned_project(db, project_id, user.account_id)
    await db.delete(project)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
