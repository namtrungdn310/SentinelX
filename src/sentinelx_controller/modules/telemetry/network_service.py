"""Network telemetry boundary: validate Agent through the public Node service."""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException

from sentinelx_common.contracts.network import (
    NetworkBatchRequest,
    NetworkBatchResponse,
    NetworkQueryResponse,
)
from sentinelx_common.contracts.policy import PolicyActionType
from sentinelx_common.contracts.realtime import RealtimeMessage
from sentinelx_common.utils.network import extract_unicast_ip_cidr
from sentinelx_controller.infrastructure.realtime.hub import RealtimeHub
from sentinelx_controller.infrastructure.realtime.publisher import CommittedPublisher
from sentinelx_controller.modules.defense.service import DefenseService
from sentinelx_controller.modules.detection.service import DetectionService
from sentinelx_controller.modules.incidents.service import IncidentService
from sentinelx_controller.modules.nodes.service import NodeService
from sentinelx_controller.modules.policy.service import PolicyService
from sentinelx_controller.modules.projects.service import ProjectService
from sentinelx_controller.modules.telemetry.network_repository import NetworkRepository


class NetworkTelemetryService:
    def __init__(
        self,
        repository: NetworkRepository,
        nodes: NodeService,
        hub: RealtimeHub,
        publisher: CommittedPublisher | None = None,
        detection_service: DetectionService | None = None,
        incident_service: IncidentService | None = None,
        policy_service: PolicyService | None = None,
        defense_service: DefenseService | None = None,
        project_service: ProjectService | None = None,
        controller_ip: str | None = None,
        default_lb_cidr: str | None = None,
    ) -> None:
        self._repository = repository
        self._nodes = nodes
        self._hub = hub
        self._publisher = publisher
        self._detection_service = detection_service
        self._incident_service = incident_service
        self._policy_service = policy_service
        self._defense_service = defense_service
        self._project_service = project_service
        self._controller_ip = controller_ip
        self._default_lb_cidr = default_lb_cidr

    async def ingest(self, request: NetworkBatchRequest) -> NetworkBatchResponse:
        if not await self._nodes.verify_agent(str(request.node_id), str(request.agent_id)):
            raise HTTPException(403, "Agent credentials invalid or not enrolled for this node")
        now = datetime.now(UTC)
        if self._defense_service is not None:
            await self._defense_service.lock_node(request.node_id)
        saved = await self._repository.save(request.node_id, request.windows, now)
        if saved:
            message = RealtimeMessage(
                event="network_feature_update",
                timestamp=now,
                data={
                    "node_id": str(request.node_id),
                    "received_at": now.isoformat(),
                    "windows": [w.model_dump(mode="json") for w in saved],
                },
            )
            if self._publisher is not None:
                self._publisher.enqueue(message)
            else:
                await self._hub.broadcast(message)

            # Evaluate network attack detection (Milestone M4)
            if self._detection_service is not None:
                node_resp = await self._nodes.get_node(str(request.node_id))
                raw_settings = (node_resp.agent_capabilities or {}).get("settings")
                active_profile = (
                    str(raw_settings.get("active_profile"))
                    if isinstance(raw_settings, dict) and raw_settings.get("active_profile")
                    else None
                )
                events = await self._detection_service.evaluate_network_windows(
                    node_id=request.node_id,
                    # A local source cannot be an incoming attacker. Never upgrade
                    # unknown evidence to inbound just because it is not local.
                    windows=[
                        window.model_copy(update={
                            "features": [
                                feature for feature in window.features
                                if str(feature.source_ip) not in node_resp.host_addresses()
                                and feature.direction != "outbound"
                            ]
                        })
                        for window in saved
                    ],
                    profile=active_profile,
                )
                # Correlate events into Incidents and evaluate Defense Policies (Milestone M5)
                if events and self._incident_service is not None:
                    project_uuid = UUID(node_resp.project_id)
                    correlated = await self._incident_service.correlate_events(
                        project_id=project_uuid,
                        node_id=request.node_id,
                        events=events,
                    )
                    if self._policy_service is not None:
                        extra_protected = [
                            c
                            for c in (
                                *(extract_unicast_ip_cidr(ip) for ip in node_resp.host_addresses()),
                                self._default_lb_cidr,
                            )
                            if c
                        ]
                        if self._project_service is not None:
                            proj = await self._project_service.get_project(node_resp.project_id)
                            proj_lb = extract_unicast_ip_cidr(proj.load_balancer.lb_url)
                            if proj_lb and proj_lb not in extra_protected:
                                extra_protected.append(proj_lb)
                        for inc, ev_list in correlated:
                            for ev in ev_list:
                                res = await self._policy_service.evaluate_event(
                                    project_id=project_uuid,
                                    event=ev,
                                    controller_ip=self._controller_ip,
                                    extra_protected_cidrs=extra_protected,
                                )
                                # Automated defense execution pipeline (Milestone M6)
                                if (
                                    res.authorized
                                    and res.is_auto_execute
                                    and res.action_type
                                    and self._defense_service is not None
                                ):
                                    policy_uuid = UUID(res.policy_id) if res.policy_id else None
                                    await self._defense_service.create_action_from_policy(
                                        node_id=request.node_id,
                                        action_type=res.action_type.value,
                                        target_ip=(
                                            res.target
                                            if res.action_type == PolicyActionType.BLOCK_IP_NFTABLES
                                            else None
                                        ),
                                        command_payload={
                                            "target": res.target,
                                            "duration_seconds": res.duration_seconds,
                                        },
                                        incident_id=UUID(inc.id),
                                        policy_id=policy_uuid,
                                    )

        return NetworkBatchResponse(processed_count=len(saved), received_at=now)

    async def query(
        self, node_id: UUID, start_time: datetime | None, end_time: datetime | None, limit: int
    ) -> NetworkQueryResponse:
        if start_time is not None and end_time is not None and start_time > end_time:
            raise HTTPException(422, "start_time must not be after end_time")
        await self._nodes.get_node(str(node_id))
        windows = await self._repository.query(node_id, start_time, end_time, limit)
        return NetworkQueryResponse(node_id=node_id, count=len(windows), windows=windows)
