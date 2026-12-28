"""Opt-in migration paths on disposable DBs in the explicitly configured QA server."""

import asyncio
import os
import subprocess
import sys
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine

URL = os.getenv("SENTINELX_MIGRATION_TEST_URL", "")
pytestmark = pytest.mark.skipif(not URL, reason="Requires isolated PostgreSQL migration QA server")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "previous",
    [
        None,
        "0004_m2_network_windows",
        "0004_m3_detection_events",
        "0009_m8_recovery_actions",
        "0010_core_reliability",
        "0011_lb_control_plane",
        "0012_level2_readiness",
        "0013_project_activity",
        "0014_node_display_name",
        "0015_agent_discovery",
    ],
)
async def test_upgrade_from_empty_or_existing_head_preserves_data(previous: str | None) -> None:
    database = "sentinelx_migration_qa_" + uuid4().hex
    admin = create_async_engine(URL, isolation_level="AUTOCOMMIT")
    target_url = make_url(URL).set(database=database)
    target = create_async_engine(target_url)
    environment = {
        **os.environ,
        "SENTINELX_DATABASE__URL": target_url.render_as_string(hide_password=False),
    }

    async def migrate(action: str, revision: str) -> None:
        await asyncio.to_thread(
            subprocess.run,
            [sys.executable, "-m", "alembic", action, revision],
            env=environment,
            check=True,
            capture_output=True,
            text=True,
        )

    try:
        async with admin.connect() as connection:
            await connection.execute(text(f'CREATE DATABASE "{database}"'))
        if previous:
            await migrate("upgrade", previous)
            project, node = uuid4(), uuid4()
            async with target.begin() as connection:
                await connection.execute(
                    text("INSERT INTO projects (id,name) VALUES (:id,'preserved')"), {"id": project}
                )
                await connection.execute(
                    text(
                        "INSERT INTO nodes (id,project_id,hostname,ip_address) "
                        "VALUES (:id,:project,'host','192.0.2.1')"
                    ),
                    {"id": node, "project": project},
                )
                await connection.execute(
                    text(
                        "INSERT INTO telemetry_metric_samples "
                        "(node_id,observed_at,cpu_usage_pct,memory_usage_pct) "
                        "VALUES (:id,now(),40,50)"
                    ),
                    {"id": node},
                )
                if previous == "0012_level2_readiness":
                    await connection.execute(
                        text(
                            "INSERT INTO incidents "
                            "(id,project_id,node_id,title,status,severity,started_at,resolved_at) "
                            "VALUES (:id,:project,:node,'CPU','RESOLVED','HIGH',"
                            "now()-interval '1 minute',now())"
                        ),
                        {"id": uuid4(), "node": node, "project": project},
                    )
                if previous == "0011_lb_control_plane":
                    # Same transaction timestamp as the first row: legacy duplicate retry.
                    await connection.execute(
                        text(
                            "INSERT INTO telemetry_metric_samples "
                            "(node_id,observed_at,cpu_usage_pct,memory_usage_pct) "
                            "VALUES (:id,now(),66,50)"
                        ),
                        {"id": node},
                    )
                    await connection.execute(
                        text(
                            "INSERT INTO defense_actions "
                            "(id,node_id,action_type,command_payload,expires_at) "
                            "VALUES (:id,:node,'ALERT_ONLY','{}',NULL)"
                        ),
                        {"id": uuid4(), "node": node},
                    )
                    await connection.execute(
                        text(
                            "INSERT INTO defense_policies "
                            "(id,project_id,name,event_type,action_type) "
                            "VALUES (:id,:project,'Legacy cache',"
                            "'memory_exhaustion_detector','CLEAR_OS_CACHE')"
                        ),
                        {"id": uuid4(), "project": project},
                    )
                    await connection.execute(
                        text("UPDATE projects SET lb_config = CAST(:config AS JSON) WHERE id=:id"),
                        {
                            "id": project,
                            "config": '{"enabled":true,"lb_url":"HTTP://LB.EXAMPLE.TEST:80/"}',
                        },
                    )
                if previous == "0004_m2_network_windows":
                    await connection.execute(
                        text(
                            "INSERT INTO telemetry_network_windows "
                            "(node_id,window_id,window_start,window_end,received_at,interface,"
                            "features,omitted_packets,skipped_windows) VALUES "
                            "(:id,:window,now()-interval '10 seconds',now(),now(),'eth0',"
                            "'[]'::jsonb,0,0)"
                        ),
                        {"id": node, "window": uuid4()},
                    )
                else:
                    await connection.execute(
                        text(
                            "INSERT INTO detection_events "
                            "(id,node_id,detector_name,severity,confidence_score,details) "
                            "VALUES (:id,:node,'migration_probe','HIGH',0.9,'{}'::jsonb)"
                        ),
                        {"id": uuid4(), "node": node},
                    )
        await migrate("upgrade", "head")
        async with target.connect() as connection:
            assert (
                await connection.execute(text("SELECT version_num FROM alembic_version"))
            ).scalars().all() == ["0016_firewall_history"]
            await connection.execute(text("SELECT history_removed_at FROM defense_actions LIMIT 1"))
            if previous:
                assert (
                    await connection.execute(
                        text("SELECT hostname, ip_address, display_name FROM nodes")
                    )
                ).one() == ("host", "192.0.2.1", None)
            if previous == "0012_level2_readiness":
                assert (
                    await connection.execute(
                        text("SELECT event FROM project_activity ORDER BY occurred_at DESC")
                    )
                ).scalars().all() == ["incident_update", "incident_alert"]
            for table in ("telemetry_network_windows", "detection_events", "detection_node_state"):
                assert (
                    await connection.execute(text("SELECT to_regclass(:table)"), {"table": table})
                ).scalar_one() == table
            if previous:
                assert (
                    await connection.execute(text("SELECT count(*) FROM telemetry_metric_samples"))
                ).scalar_one() == 1
                if previous == "0011_lb_control_plane":
                    assert (
                        await connection.execute(
                            text("SELECT cpu_usage_pct FROM telemetry_metric_samples")
                        )
                    ).scalar_one() == 66
                    assert (
                        await connection.execute(
                            text("SELECT expires_at=created_at FROM defense_actions")
                        )
                    ).scalar_one() is True
                    assert (
                        await connection.execute(text("SELECT enabled FROM defense_policies"))
                    ).scalar_one() is False
                    assert (
                        await connection.execute(text("SELECT lb_endpoint FROM projects"))
                    ).scalar_one() == "http://lb.example.test"
                table = (
                    "telemetry_network_windows"
                    if previous.endswith("network_windows")
                    else "detection_events"
                )
                assert (
                    await connection.execute(text(f"SELECT count(*) FROM {table}"))
                ).scalar_one() == 1
        if previous == "0011_lb_control_plane":
            await asyncio.to_thread(
                subprocess.run,
                [sys.executable, "-m", "alembic", "check"],
                env=environment,
                check=True,
                capture_output=True,
                text=True,
            )
        await migrate("downgrade", "0009_m8_recovery_actions")
        await migrate("upgrade", "head")
    finally:
        await target.dispose()
        async with admin.connect() as connection:
            await connection.execute(text(f'DROP DATABASE IF EXISTS "{database}" WITH (FORCE)'))
        await admin.dispose()
