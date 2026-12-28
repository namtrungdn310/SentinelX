"""REST API routes for Policy and IP Whitelist."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from sentinelx_common.contracts.policy import (
    DefensePolicyCreateRequest,
    DefensePolicyListResponse,
    DefensePolicyResponse,
    DefensePolicyUpdateRequest,
    IPWhitelistCreateRequest,
    IPWhitelistListResponse,
    IPWhitelistResponse,
    PolicyDecisionResponse,
    PolicyEvaluationRequest,
    PolicyEvaluationResult,
)
from sentinelx_controller.infrastructure.database.session import get_db_session
from sentinelx_controller.infrastructure.realtime.publisher import (
    CommittedPublisher,
    get_publisher,
    notify_change,
)
from sentinelx_controller.modules.policy.engine import PolicyEngine
from sentinelx_controller.modules.policy.repository import PolicyRepository
from sentinelx_controller.modules.policy.service import (
    PolicyService,
    get_policy_engine,
)

router = APIRouter(tags=["policy"])


def get_policy_service(
    request: Request,
    publisher: Annotated[CommittedPublisher, Depends(get_publisher)],
    session: Annotated[AsyncSession, Depends(get_db_session, scope="function")],
    engine: Annotated[PolicyEngine, Depends(get_policy_engine)],
) -> PolicyService:
    """Dependency injection for PolicyService."""
    repo = PolicyRepository(session)
    return PolicyService(
        repository=repo,
        publisher=publisher,
        engine=engine,
        protected_cidrs=request.app.state.settings.safety.protected_cidrs,
    )


# ─── DEFENSE POLICIES ───


@router.get("/policy-decisions", response_model=list[PolicyDecisionResponse])
async def list_decisions(
    service: Annotated[PolicyService, Depends(get_policy_service)],
    node_id: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[PolicyDecisionResponse]:
    return await service.list_decisions(node_id, limit, offset)


@router.post(
    "/projects/{project_id}/defense-policies",
    response_model=DefensePolicyResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new defense policy for a project",
    dependencies=[Depends(notify_change("policies"))],
)
async def create_policy(
    project_id: str,
    request: DefensePolicyCreateRequest,
    service: Annotated[PolicyService, Depends(get_policy_service)],
) -> DefensePolicyResponse:
    """Create a defense policy."""
    return await service.create_policy(project_id, request)


@router.post(
    "/projects/{project_id}/defense-policies/seed-defaults",
    response_model=DefensePolicyListResponse,
    status_code=status.HTTP_200_OK,
    summary="Idempotently seed default defense policies for a project",
    dependencies=[Depends(notify_change("policies"))],
)
async def seed_default_policies(
    project_id: str,
    service: Annotated[PolicyService, Depends(get_policy_service)],
) -> DefensePolicyListResponse:
    """Seed canonical system defense policies if missing."""
    return await service.seed_default_policies(project_id)


@router.get(
    "/defense-policies",
    response_model=DefensePolicyListResponse,
    status_code=status.HTTP_200_OK,
    summary="List defense policies with optional project filter",
)
async def list_policies(
    service: Annotated[PolicyService, Depends(get_policy_service)],
    project_id: Annotated[str | None, Query(description="Filter by project UUID")] = None,
) -> DefensePolicyListResponse:
    """List policies."""
    return await service.list_policies(project_id_str=project_id)


@router.get(
    "/defense-policies/{policy_id}",
    response_model=DefensePolicyResponse,
    status_code=status.HTTP_200_OK,
    summary="Get single defense policy details",
)
async def get_policy(
    policy_id: str,
    service: Annotated[PolicyService, Depends(get_policy_service)],
) -> DefensePolicyResponse:
    """Get policy by ID."""
    return await service.get_policy(policy_id)


@router.patch(
    "/defense-policies/{policy_id}",
    response_model=DefensePolicyResponse,
    status_code=status.HTTP_200_OK,
    summary="Update a defense policy",
    dependencies=[Depends(notify_change("policies"))],
)
async def update_policy(
    policy_id: str,
    request: DefensePolicyUpdateRequest,
    service: Annotated[PolicyService, Depends(get_policy_service)],
) -> DefensePolicyResponse:
    """Update policy fields."""
    return await service.update_policy(policy_id, request)


@router.delete(
    "/defense-policies/{policy_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a defense policy",
    dependencies=[Depends(notify_change("policies"))],
)
async def delete_policy(
    policy_id: str,
    service: Annotated[PolicyService, Depends(get_policy_service)],
) -> None:
    """Delete policy."""
    await service.delete_policy(policy_id)


# ─── IP WHITELIST ───


@router.post(
    "/projects/{project_id}/ip-whitelist",
    response_model=IPWhitelistResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Add an IP or CIDR to project whitelist",
    dependencies=[Depends(notify_change("policies"))],
)
async def create_whitelist(
    project_id: str,
    request: IPWhitelistCreateRequest,
    service: Annotated[PolicyService, Depends(get_policy_service)],
) -> IPWhitelistResponse:
    """Add safe IP/CIDR."""
    return await service.create_whitelist(project_id, request)


@router.get(
    "/projects/{project_id}/ip-whitelist",
    response_model=IPWhitelistListResponse,
    status_code=status.HTTP_200_OK,
    summary="List IP whitelist for a project",
)
async def list_whitelist(
    project_id: str,
    service: Annotated[PolicyService, Depends(get_policy_service)],
) -> IPWhitelistListResponse:
    """List whitelist entries."""
    return await service.list_whitelist(project_id)


@router.delete(
    "/ip-whitelist/{whitelist_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete an IP whitelist entry",
    dependencies=[Depends(notify_change("policies"))],
)
async def delete_whitelist(
    whitelist_id: str,
    service: Annotated[PolicyService, Depends(get_policy_service)],
) -> None:
    """Delete whitelist entry."""
    await service.delete_whitelist(whitelist_id)


# ─── DRY RUN EVALUATION ───


@router.post(
    "/projects/{project_id}/policy/evaluate",
    response_model=PolicyEvaluationResult,
    status_code=status.HTTP_200_OK,
    summary="Dry-run evaluate a detection event against project policies",
)
async def evaluate_policy_dry_run(
    project_id: str,
    request: PolicyEvaluationRequest,
    service: Annotated[PolicyService, Depends(get_policy_service)],
) -> PolicyEvaluationResult:
    """Dry run evaluate."""
    return await service.dry_run_evaluation(project_id, request)
